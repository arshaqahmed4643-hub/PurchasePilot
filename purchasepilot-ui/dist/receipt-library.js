import { scanReceipt } from './receipt-ocr.js';
import { RECEIPT_FILE_ACCEPT, RECEIPT_FILE_TYPES, receiptDisplay, receiptReview } from './model.js';
import { cropReceipt } from './receipt-autocrop.js';
import { fetchAccountData, requireSensitiveAccess } from './account-session.js';

export function receiptImageUrl(id) {
  return `/api/receipts/${encodeURIComponent(id)}/image`;
}

export function receiptPdfPreview(id, localUrl, alreadyVerified = false) {
  const container = document.createElement('div');
  container.className = 'receipt-pdf-preview';
  const frame = document.createElement('iframe');
  frame.title = 'Original receipt PDF';
  frame.className = 'receipt-pdf-frame';
  const url = `/api/receipts/${encodeURIComponent(id)}/pdf`;
  if (localUrl || alreadyVerified) {
    frame.src = localUrl || url;
    container.append(frame);
    return container;
  }
  const show = document.createElement('button');
  show.type = 'button';
  show.className = 'button secondary';
  show.textContent = 'Preview PDF';
  frame.hidden = true;
  show.addEventListener('click', async () => {
    if (!await requireSensitiveAccess('library') || !container.closest('dialog[open]')) return;
    frame.src = url;
    frame.hidden = false;
    show.hidden = true;
    frame.focus();
  });
  container.append(show, frame);
  return container;
}

async function readResponse(response, errorMessage) {
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error || errorMessage);
  }
  return response.json();
}

export function setupReceiptLibrary({ openPurchase, linkedPurchase, linkedCoverage, openCoverage,
  useReceipt, enterManually, onEntriesChange, onLinksChange, onRefundImported, getAutoCropDefault }) {
  const get = id => document.getElementById(id);
  const dialog = get('receipt-library');
  const heading = get('receipt-library-title');
  const close = get('close-receipt-library');
  const list = get('receipt-library-list');
  const unlinked = get('receipt-unlinked');
  const unlinkedList = get('receipt-unlinked-list');
  const pendingToggle = get('receipt-pending-toggle');
  const pendingInfo = get('receipt-pending-info');
  const pendingHelp = get('receipt-pending-help');
  const status = get('receipt-library-status');
  const batchPanel = get('receipt-batch');
  const batchResults = get('receipt-batch-results');
  const batch = [];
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
  input.accept = RECEIPT_FILE_ACCEPT;
  const emailInput = get('receipt-email-upload');
  const reupload = get('reupload-receipt');
  const preview = get('receipt-image-preview');
  const scan = get('scan-saved-receipt');
  const manual = get('enter-scanned-receipt');
  const openLinked = get('open-linked-purchase');
  const remove = get('delete-unlinked-receipt');
  const deleteDialog = get('receipt-delete-dialog');
  let selected;
  let uploadPreview;
  let stream;
  let busy = false;
  let uploadingBatch = false;
  let checkingAccess = false;
  let browsing = false;
  let viewingUnlinked = false;
  let idleTimer;
  let lastActivity = 0;
  let opening = 0;
  let entries;
  let summary;
  let listVersion = 0;
  let original;
  let straightened;
  let autoCropTried = false;
  let autoCropEnabled = true;
  let turns = 0;
  let emailReviewQueue;

  function rememberReview(entry, fields) {
    const review = receiptReview(fields);
    if (!Object.keys(review).length) return;
    const update = item => item.id === entry.id ? { ...item, review: { ...item.review, ...review } } : item;
    entries = entries?.map(update);
    summary = summary?.map(update);
    onEntriesChange();
    void fetchAccountData(`/api/receipts/${entry.id}/review-preview`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ store: fields.store, amount: fields.amount, date: fields.date }),
    }).catch(() => {});
  }

  function setDisclosure(button, panel, expanded) {
    button.setAttribute('aria-expanded', String(expanded));
    panel.hidden = !expanded;
  }
  pendingToggle.addEventListener('click', () => setDisclosure(pendingToggle, unlinkedList, unlinkedList.hidden));
  pendingInfo.addEventListener('click', () => setDisclosure(pendingInfo, pendingHelp, pendingHelp.hidden));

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
    if (uploadPreview) URL.revokeObjectURL(uploadPreview);
    uploadPreview = undefined;
    selected = entry;
    get('receipt-image-actions').hidden = !entry;
    preview.hidden = !entry || !entry.type.startsWith('image/');
    if (!preview.hidden) {
      if (entry.localFile) uploadPreview = URL.createObjectURL(entry.localFile);
      preview.src = uploadPreview || receiptImageUrl(entry.id);
    }
    else preview.removeAttribute('src');
    const purchase = entry && linkedPurchase(entry.id);
    scan.hidden = manual.hidden = !!purchase;
    openLinked.hidden = !purchase;
    remove.hidden = !entry || !!purchase || !!linkedCoverage(entry.id) || !browsing || !!entry.localFile;
  }

  async function loadEntries(full = false) {
    const version = ++listVersion;
    const loaded = await readResponse(await fetchAccountData(full ? '/api/receipts' : '/api/receipts/status'), 'Could not load the receipt library.');
    if (version !== listVersion) return;
    if (full) entries = loaded;
    else summary = loaded;
    onEntriesChange();
  }

  function renderEntries() {
    const linked = (entries || []).filter(entry => linkedPurchase(entry.id) || linkedCoverage(entry.id));
    const pending = (entries || []).filter(entry => !linkedPurchase(entry.id) && !linkedCoverage(entry.id));
    if (emailReviewQueue) {
      unlinked.hidden = true;
      if (!list.hidden) {
        renderRows(list, pending.filter(entry => entry.type === 'message/rfc822' && emailReviewQueue.has(entry.id)),
          'Imported emails to review', 'These imported emails have already been reviewed or removed.');
      }
      return;
    }
    unlinked.hidden = list.hidden || !pending.length;
    pendingToggle.textContent = 'Pending Receipts (' + pending.length + ')';
    renderRows(list, linked, 'Saved receipts', 'No linked receipts yet.');
    renderRows(unlinkedList, pending, 'Pending receipts');
  }

  function showLibraryList() {
    viewingUnlinked = false;
    heading.textContent = emailReviewQueue ? 'Review imported emails' : 'Receipt Library';
    heading.nextElementSibling.textContent = emailReviewQueue ? 'Select an email to review its purchase details.' :
      'View linked purchases and plans, or review pending uploads.';
    close.setAttribute('aria-label', 'Close');
    select(null);
    updateStatus('');
    list.hidden = false;
    renderEntries();
  }

  function renderRows(host, records, label, emptyMessage) {
    host.replaceChildren();
    if (emptyMessage) {
      const title = document.createElement('h3');
      title.className = 'receipt-list-heading';
      title.textContent = `${label} (${records.length})`;
      host.append(title);
    }
    if (!records.length) {
      if (!emptyMessage) return;
      const note = document.createElement('p');
      note.className = 'muted-text';
      note.textContent = emptyMessage;
      host.append(note);
      return;
    }
    const rows = document.createElement('ul');
    rows.className = 'receipt-list-rows';
    rows.setAttribute('aria-label', label);
    for (const entry of records) {
      const purchase = linkedPurchase(entry.id);
      const plan = linkedCoverage(entry.id);
      const { label: title, kind, timing, hasDetails } = receiptDisplay(entry, purchase);
      const description = purchase?.item || plan?.plan;
      const action = purchase || plan ? 'View' : 'Review';
      const row = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'receipt-list-open';
      button.dataset.imageId = entry.id;
      const copy = document.createElement('span');
      const name = document.createElement('strong');
      name.textContent = title;
      const details = document.createElement('small');
      details.textContent = [...new Set([description, timing, kind, !purchase && entry.review?.possibleDuplicate && 'Possible duplicate',
        hasDetails && entry.name].filter(value => value && value !== title))].join(' · ');
      copy.append(name, details);
      const actionText = document.createElement('span');
      actionText.className = 'receipt-list-action';
      actionText.textContent = action;
      button.append(copy, actionText);
      button.addEventListener('click', async () => {
        if (busy) return;
        if (purchase) {
          openPurchase(purchase.id);
        } else if (plan) {
          openCoverage(plan.id);
        } else {
          viewingUnlinked = true;
          heading.textContent = entry.name;
          heading.nextElementSibling.textContent = 'Scan this receipt or enter its purchase details.';
          close.setAttribute('aria-label', 'Back to Receipt Library');
          list.hidden = unlinked.hidden = true;
          select(entry);
          updateStatus('');
          if (emailReviewQueue) {
            const session = opening;
            setBusy(true);
            await process(entry, session);
            if (session === opening && dialog.open) setBusy(false);
          } else scan.focus();
        }
      });
      const deleteButton = document.createElement('button');
      deleteButton.type = 'button';
      deleteButton.className = 'button danger receipt-list-delete';
      deleteButton.textContent = 'Delete';
      deleteButton.setAttribute('aria-label', `Delete ${entry.name || title}`);
      deleteButton.addEventListener('click', () => removeLibraryEntry(entry, deleteButton));
      button.disabled = busy;
      deleteButton.disabled = busy;
      row.append(button, deleteButton);
      rows.append(row);
    }
    host.append(rows);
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
    if (viewingUnlinked) showLibraryList();
    else if (batch.some(result => result.entry?.id === entry.id)) {
      select(null);
      updateStatus('');
    }
    else dialog.close();
    useReceipt(entry, fields);
  }

  async function process(entry, session) {
    stopCamera();
    updateStatus('Preparing text recognition…');
    try {
      if (entry.type === 'message/rfc822') {
        const email = entry.emailFields ??
          await readResponse(await fetchAccountData(`/api/receipts/${entry.id}/email`), 'Could not read this email.');
        if (email.embedded && (!email.date || !email.amount)) {
          updateStatus('Reading the attached image…');
          const bytes = Uint8Array.from(atob(email.embedded.data), c => c.charCodeAt(0));
          const scanned = await scanReceipt(new Blob([bytes], { type: email.embedded.type }), () => {}).catch(() => ({}));
          for (const key of ['store','date','amount','category']) email[key] ||= scanned[key];
        }
        if (session === opening && dialog.open) {
          if (!entry.emailFields || email.embedded) rememberReview(entry, email);
          finish(entry, email);
        }
        return;
      }
      if (entry.type === 'application/pdf') {
        updateStatus('Reading receipt PDF…');
        const fields = entry.pdfFields ?? await readResponse(
          await fetchAccountData(`/api/receipts/${entry.id}/pdf-fields`), 'Could not read this PDF.');
        if (session === opening && dialog.open) finish(entry, Object.keys(fields).length ? fields : undefined);
        return;
      }
      let image = entry.localFile;
      if (!image) {
        const response = await fetchAccountData(receiptImageUrl(entry.id));
        if (!response.ok) throw new Error('Could not open the saved image.');
        image = await response.blob();
      }
      const fields = await scanReceipt(image, message => {
        if (session === opening) updateStatus(message);
      });
      if (session !== opening || !dialog.open) return;
      rememberReview(entry, fields);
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
        updateStatus('We couldn’t read this receipt. Upload another file, or enter the details manually.', true);
      }
    }
  }

  async function saveUpload(file) {
    const extension = file.name.split('.').pop().toLowerCase();
    const type = Object.hasOwn(RECEIPT_FILE_TYPES, extension) ? RECEIPT_FILE_TYPES[extension] : file.type;
    const response = await fetchAccountData('/api/receipts', {
      method: 'POST',
      headers: { 'Content-Type': type, 'X-Receipt-Name': encodeURIComponent(file.name) },
      body: file,
    });
    const { emailFields, pdfFields, ...entry } = await readResponse(response, 'The receipt could not be saved.');
    if (entry.refundId) {
      await onRefundImported(entry.refundId);
      return entry;
    }
    listVersion++;
    entries = [entry, ...(entries || []).filter(item => item.id !== entry.id)];
    summary = [entry, ...(summary || []).filter(item => item.id !== entry.id)];
    onEntriesChange();
    const localFile = file.type === entry.type ? file : new Blob([file], { type: entry.type });
    return { ...entry, localFile, emailFields, pdfFields };
  }

  function renderBatch() {
    batchPanel.hidden = !batch.length;
    batchResults.replaceChildren();
    for (const result of batch) {
      const row = document.createElement('li');
      const description = document.createElement('div');
      const name = document.createElement('strong');
      name.textContent = result.name;
      const detail = document.createElement('small');
      const purchase = result.entry && linkedPurchase(result.entry.id);
      const plan = result.entry && linkedCoverage(result.entry.id);
      detail.textContent = result.error || (result.entry?.refundId ? 'Tracked in Refunds' :
        purchase ? 'Linked to a purchase' : plan ? 'Linked to a protection plan' : 'Ready for review');
      description.append(name, detail);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'button secondary';
      button.disabled = busy;
      button.textContent = result.error ? 'Retry' : result.entry?.refundId ? 'View refund' :
        purchase ? 'View purchase' : plan ? 'View coverage' : 'Review';
      button.setAttribute('aria-label', `${button.textContent} ${result.name}`);
      if (result.entry?.id) {
        button.dataset.imageId = result.entry.id;
        button.setAttribute('aria-pressed', String(selected?.id === result.entry.id));
      }
      button.addEventListener('click', () => {
        if (busy) return;
        if (!result.entry) {
          void upload([result.file], result);
          return;
        }
        if (result.entry.refundId) {
          dialog.close();
          void onRefundImported(result.entry.refundId, true);
          return;
        }
        const linked = linkedPurchase(result.entry.id);
        if (linked) {
          openPurchase(linked.id);
          return;
        }
        const coverage = linkedCoverage(result.entry.id);
        if (coverage) {
          openCoverage(coverage.id);
          return;
        }
        select(result.entry);
        void retry();
      });
      row.append(description, button);
      batchResults.append(row);
    }
  }

  async function saveBatch(files, retryResult) {
    const results = retryResult ? [retryResult] : files.map(file => ({ file, name: file.name }));
    if (!retryResult) batch.push(...results);
    select(null);
    for (const [index, result] of results.entries()) {
      updateStatus(`Saving receipt ${index + 1} of ${results.length}…`);
      try {
        result.entry = await saveUpload(result.file);
        delete result.file;
        delete result.error;
      } catch (error) {
        result.error = error.message || 'The receipt could not be saved.';
      }
    }
    const saved = results.filter(result => result.entry).length;
    const failed = results.length - saved;
    updateStatus(failed ? `${saved} saved, ${failed} could not be uploaded.` :
      `${saved} ${saved === 1 ? 'file' : 'files'} saved. Open an import below to review it.`);
    renderBatch();
  }

  async function upload(files, retryResult) {
    if (!files.length || busy || !dialog.open) return;
    const session = opening;
    stopCamera();
    setBusy(true);
    uploadingBatch = files.length > 1 || batch.length > 0;
    if (uploadingBatch) close.disabled = true;
    updateStatus('Saving the receipt file…');
    try {
      if (uploadingBatch) {
        await saveBatch(files, retryResult);
        return;
      }
      const entry = await saveUpload(files[0]);
      if (session !== opening || !dialog.open) return;
      if (entry.refundId) {
        dialog.close();
        await onRefundImported(entry.refundId, true);
        return;
      }
      select(entry);
      renderEntries();
      if (session === opening && dialog.open) await process(selected, session);
    } catch (error) {
      if (session === opening) updateStatus(error.message);
    } finally {
      const focusBatch = uploadingBatch && dialog.open;
      uploadingBatch = false;
      close.disabled = false;
      if (session === opening) {
        setBusy(false);
        if (focusBatch) batchResults.querySelector('button')?.focus();
      }
    }
  }

  async function retry() {
    const entry = selected;
    if (!entry || busy) return;
    if (!entry.localFile && !await requireSensitiveAccess('library')) return;
    if (!dialog.open || busy || selected !== entry) return;
    setBusy(true);
    const session = opening;
    try { await process(entry, session); }
    finally {
      if (session === opening) {
        setBusy(false);
        if (dialog.open && selected === entry && batch.some(result => result.entry === entry)) manual.focus();
      }
    }
  }

  async function libraryActivity(action) {
    try {
      const response = await fetchAccountData('/api/account/library-activity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
        keepalive: action === 'close',
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  function resetIdleTimer() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => dialog.close(), 60 * 60 * 1000);
  }

  async function keepLibraryActive(event) {
    if (!event.isTrusted || !browsing || !dialog.open || Date.now() - lastActivity < 30_000) return;
    lastActivity = Date.now();
    if (await libraryActivity('active')) {
      if (browsing) resetIdleTimer();
    } else if (browsing) dialog.close();
  }

  async function openLibrary(adding = false, selectedId, reviewQueue) {
    if (dialog.open || checkingAccess) return;
    if (!adding) {
      checkingAccess = true;
      try {
        if (!await requireSensitiveAccess('library') || !await libraryActivity('open')) return;
      } finally {
        checkingAccess = false;
      }
      browsing = true;
      lastActivity = Date.now();
      resetIdleTimer();
    }
    opening += 1;
    emailReviewQueue = reviewQueue;
    const session = opening;
    select(null);
    batch.length = 0;
    renderBatch();
    list.replaceChildren();
    unlinked.hidden = true;
    setDisclosure(pendingToggle, unlinkedList, !adding && !selectedId);
    setDisclosure(pendingInfo, pendingHelp, false);
    viewingUnlinked = false;
    close.setAttribute('aria-label', 'Close');
    heading.textContent = selectedId ? 'Review receipt' : adding ? 'Add Receipt' : emailReviewQueue ? 'Review imported emails' : 'Receipt Library';
    heading.nextElementSibling.textContent = selectedId ? 'Save the purchase details to clear this reminder.' :
      adding ? 'Choose a source to start a purchase.' : emailReviewQueue ? 'Select an email to review its purchase details.' :
        'View linked purchases and plans, or review pending uploads.';
    dialog.querySelector('.receipt-sources').hidden = !adding;
    get('enter-receipt-without-photo').hidden = !adding;
    list.hidden = adding || Boolean(selectedId);
    dialog.showModal();
    setBusy(true);
    updateStatus('');
    try {
      if (!adding) {
        await loadEntries(true);
        await loadEntries();
      }
      if (session !== opening || !dialog.open) return;
      select(entries?.find(entry => entry.id === selectedId));
      if (emailReviewQueue && selectedId && (!selected || selected.type !== 'message/rfc822' ||
          linkedPurchase(selectedId) || linkedCoverage(selectedId))) {
        showLibraryList();
        return;
      }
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
  function backToList() {
    showLibraryList();
    if (!unlinked.hidden) pendingToggle.focus();
    else close.focus();
  }

  close.addEventListener('click', () => {
    if (viewingUnlinked) {
      if (!busy) backToList();
    }
    else dialog.close();
  });
  dialog.addEventListener('cancel', event => {
    if (uploadingBatch) {
      event.preventDefault();
      return;
    }
    if (!viewingUnlinked) return;
    event.preventDefault();
    if (!busy) backToList();
  });
  function confirmLibraryDelete(name) {
    get('receipt-delete-message').textContent = `Are you sure you want to delete “${name}”? Any linked purchase or saved protection plan will stay in PurchasePilot.`;
    deleteDialog.returnValue = '';
    deleteDialog.showModal();
    return new Promise(resolve => {
      deleteDialog.addEventListener('close', () => resolve(deleteDialog.returnValue === 'delete'), { once: true });
    });
  }

  async function deleteUpload(id, libraryEntry, isActive = () => true) {
    if (!await requireSensitiveAccess('library') || !isActive()) return false;
    const confirmed = libraryEntry
      ? await confirmLibraryDelete(libraryEntry.name || 'this receipt')
      : window.confirm('Are you sure you want to delete this unlinked receipt?');
    if (!confirmed || !isActive()) return false;
    const suffix = libraryEntry ? '' : '/unlinked';
    const result = await readResponse(await fetchAccountData(`/api/receipts/${encodeURIComponent(id)}${suffix}`, { method: 'DELETE' }),
      'Could not delete this receipt.');
    listVersion++;
    entries = (entries || []).filter(item => item.id !== id);
    summary = (summary || []).filter(item => item.id !== id);
    const pending = batch.findIndex(result => result.entry?.id === id);
    if (pending !== -1) {
      batch.splice(pending, 1);
      renderBatch();
    }
    try {
      if (result.linksChanged) await onLinksChange();
    } finally {
      onEntriesChange();
    }
    return true;
  }

  async function removeLibraryEntry(entry, trigger) {
    if (!entry || busy || !dialog.open) return;
    const session = opening;
    const isActive = () => opening === session && dialog.open;
    let deleted = false;
    setBusy(true);
    try {
      deleted = await deleteUpload(entry.id, entry, isActive);
      if (deleted && isActive()) {
        showLibraryList();
        updateStatus('Receipt deleted.');
      }
    } catch (error) {
      if (isActive()) updateStatus(error.message);
    } finally {
      if (isActive()) {
        setBusy(false);
        const next = list.querySelector('button') || (!unlinked.hidden && pendingToggle) || close;
        (deleted ? next : trigger).focus();
      }
    }
  }
  remove.addEventListener('click', () => removeLibraryEntry(selected, remove));
  function endBrowsing() {
    if (!browsing) return;
    browsing = false;
    clearTimeout(idleTimer);
    void libraryActivity('close');
  }

  dialog.addEventListener('close', () => {
    if (!dialog.open) {
      endBrowsing();
      stopCamera();
      select(null);
      batch.length = 0;
      renderBatch();
    }
  });
  for (const event of ['pointerdown', 'keydown', 'scroll']) {
    dialog.addEventListener(event, keepLibraryActive, { capture: true, passive: true });
  }
  window.addEventListener('pagehide', endBrowsing);
  reupload.addEventListener('click', () => input.click());
  get('choose-photo').addEventListener('click', () => input.click());
  get('choose-email').addEventListener('click', () => emailInput.click());
  for (const picker of [input, emailInput]) picker.addEventListener('change', () => {
    const files = Array.from(picker.files);
    picker.value = '';
    void upload(files);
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
  get('start-receipt-camera').addEventListener('click', () => {
    autoCropEnabled = getAutoCropDefault();
    autoCrop.setAttribute('aria-pressed', String(autoCropEnabled));
    void startCamera();
  });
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
      if (blob) void upload([new File([blob], `Receipt ${new Date().toISOString().slice(0, 10)}.jpg`, { type: blob.type })]);
      else updateStatus('Could not save this scan. Try again or retake the photo.');
    }, 'image/jpeg', 0.95);
  });
  scan.addEventListener('click', retry);
  manual.addEventListener('click', () => finish(selected));
  openLinked.addEventListener('click', () => {
    const purchase = linkedPurchase(selected.id);
    if (purchase) openPurchase(purchase.id);
  });
  async function refresh() {
    if (dialog.open && batch.length && !uploadingBatch) renderBatch();
    if (browsing && dialog.open) {
      const session = opening;
      await loadEntries(true);
      if (session === opening && dialog.open) renderEntries();
    }
    await loadEntries();
  }
  return {
    loadEntries, refresh, deleteUpload, list: () => summary, openReceipt: id => openLibrary(false, id), close: () => dialog.close(),
    reviewEmails: ids => ids.length ? openLibrary(false, ids.length === 1 ? ids[0] : undefined, new Set(ids)) : undefined,
    async saveReceipts(files) {
      let saved = 0;
      let refunds = 0;
      const failed = [];
      for (const file of files) {
        try {
          const entry = await saveUpload(file);
          if (entry.refundId) refunds++;
          else saved++;
        } catch (error) {
          failed.push({ file, error: error.message || 'The receipt could not be saved.' });
        }
      }
      if (browsing && dialog.open && !busy && !list.hidden) renderEntries();
      return { saved, refunds, failed };
    },
  };
}
