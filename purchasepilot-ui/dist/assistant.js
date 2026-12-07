import { fetchAccountData } from './account-session.js';
import { prefersReducedMotion } from './settings.js';
import { dateLabel, money, RECEIPT_FILE_TYPES, SCOUT_ATTACHMENT_LIMIT, SCOUT_FILE_ACCEPT, SCOUT_MAX_ATTACHMENTS, validDate } from './model.js';

const lookupActions = ['search', 'sum', 'returns', 'warranties', 'detail', 'edit', 'delete', 'refund'];
const recordingFormat = 'audio/webm;codecs=opus';

function formatReply(row, content) {
  let block;
  for (const line of content.split(/\r?\n/)) {
    const match = /^(?:(#{1,6})\s+|[-*]\s+|(\d+)[.)]\s+)(.+)$/.exec(line);
    if (!line.trim()) {
      block = undefined;
      continue;
    }
    const tag = !match ? 'p' : match[1] ? 'h3' : match[2] ? 'ol' : 'ul';
    if (block?.localName !== tag || tag === 'h3') {
      block = document.createElement(tag);
      if (tag === 'ol') block.start = Number(match[2]);
      row.append(block);
    }
    let target = block;
    if (tag === 'ul' || tag === 'ol') {
      target = document.createElement('li');
      block.append(target);
    } else if (block.childNodes.length) block.append(document.createElement('br'));
    const body = match ? match[3] : line;
    for (const part of body.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g)) {
      const inline = part.startsWith('**') && part.endsWith('**') && part.length > 4 ? 'strong'
        : /^`[^`]+`$/.test(part) ? 'code' : /^\*[^*]+\*$/.test(part) ? 'em' : null;
      if (!inline) target.append(part);
      else {
        const element = document.createElement(inline);
        const trim = inline === 'strong' ? 2 : 1;
        element.textContent = part.slice(trim, -trim);
        target.append(element);
      }
    }
  }
}

function fileExtension(file) {
  return file.name.split('.').pop().toLowerCase();
}

async function scoutAttachment(file) {
  const extension = fileExtension(file);
  const type = Object.hasOwn(RECEIPT_FILE_TYPES, extension) ? RECEIPT_FILE_TYPES[extension] : file.type;
  const source = file.type === type ? file : new Blob([file], { type });
  if (!type.startsWith('image/') ||
      (['image/jpeg', 'image/png', 'image/webp'].includes(type) && file.size <= 12 * 1024 * 1024)) return source;

  try {
    const bitmap = await createImageBitmap(source);
    const canvas = document.createElement('canvas');
    try {
      const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    } finally {
      bitmap.close();
    }
    return await new Promise((resolve, reject) => canvas.toBlob(
      blob => blob ? resolve(blob) : reject(new Error('Image conversion failed')), 'image/jpeg', 0.92));
  } catch {
    throw new Error(`Scout couldn’t read “${file.name}”. Remove it or choose another copy.`);
  }
}

function setupDictation({ dialog, mic, prompt, status, send }) {
  let dictation;

  function clear(session) {
    clearTimeout(session.timer);
    session.stream?.getTracks().forEach(track => track.stop());
    if (dictation !== session) return;
    dictation = undefined;
    send.disabled = false;
    mic.disabled = false;
    mic.setAttribute('aria-pressed', 'false');
    mic.setAttribute('aria-label', 'Dictate message');
    mic.title = 'Dictate message';
  }

  dialog.addEventListener('close', () => {
    if (dialog.open || !dictation) return;
    const session = dictation;
    session.controller.abort();
    if (session.recorder?.state === 'recording') session.recorder.stop();
    clear(session);
    status.textContent = '';
  });

  mic.addEventListener('click', async () => {
    if (dictation?.recorder?.state === 'recording') {
      dictation.recorder.stop();
      mic.disabled = true;
      return;
    }
    if (dictation || send.disabled) return;
    if (!navigator.mediaDevices?.getUserMedia || !globalThis.MediaRecorder?.isTypeSupported(recordingFormat)) {
      status.textContent = 'Microphone recording is unavailable on this device.';
      return;
    }
    const session = { controller: new AbortController() };
    dictation = session;
    send.disabled = true;
    mic.disabled = true;
    status.textContent = 'Opening microphone…';
    try {
      session.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (session.controller.signal.aborted || !dialog.open) {
        clear(session);
        return;
      }
      const recorder = new MediaRecorder(session.stream, { mimeType: recordingFormat, audioBitsPerSecond: 64000 });
      session.recorder = recorder;
      const chunks = [];
      recorder.addEventListener('dataavailable', event => chunks.push(event.data));
      recorder.addEventListener('error', () => {
        if (dictation !== session) return;
        session.controller.abort();
        clear(session);
        status.textContent = 'The microphone recording failed. Try again.';
      }, { once: true });
      recorder.addEventListener('stop', async () => {
        clearTimeout(session.timer);
        session.stream.getTracks().forEach(track => track.stop());
        if (!dialog.open || session.controller.signal.aborted) return;
        mic.disabled = true;
        mic.setAttribute('aria-pressed', 'false');
        status.textContent = 'Transcribing…';
        try {
          const response = await fetchAccountData('/api/assistant/transcribe', {
            method: 'POST', signal: session.controller.signal,
            body: new Blob(chunks, { type: 'audio/webm' }),
          });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error);
          if (session.controller.signal.aborted || !dialog.open) return;
          const prefix = prompt.value.trimEnd();
          const combined = prefix ? prefix + ' ' + result.text : result.text;
          prompt.value = combined.slice(0, prompt.maxLength);
          prompt.focus();
          status.textContent = combined.length > prompt.maxLength
            ? 'Dictation reached the message limit. Review the text before sending.'
            : 'Review your dictation before sending.';
        } catch (error) {
          if (!session.controller.signal.aborted && dialog.open) {
            status.textContent = error.message || 'Scout could not transcribe the recording.';
          }
        } finally {
          clear(session);
        }
      }, { once: true });
      recorder.start();
      mic.disabled = false;
      mic.setAttribute('aria-pressed', 'true');
      mic.setAttribute('aria-label', 'Stop recording and transcribe');
      mic.title = 'Stop recording and transcribe';
      status.textContent = 'Recording. Click the microphone again to stop.';
      session.timer = setTimeout(() => {
        if (recorder.state === 'recording') recorder.stop();
      }, 60000);
    } catch {
      clear(session);
      if (!session.controller.signal.aborted && dialog.open) {
        status.textContent = 'Could not open the microphone. Check your device permissions.';
      }
    }
  });
  return () => Boolean(dictation);
}

function matchingPurchases(purchases, plan) {
  const { action, from, through, category } = plan;
  if ((from !== null && !validDate(from)) || (through !== null && !validDate(through)) ||
      (from && through && from > through)) throw new Error('Please specify a valid date range.');
  const field = action === 'returns' ? 'returnBy' : action === 'warranties' ? 'warrantyEnd' : 'date';
  const target = plan.target?.trim().toLowerCase();
  return purchases.filter(purchase => {
    const names = [purchase.item, purchase.store].map(name => name.toLowerCase());
    const date = purchase[field];
    return date && (!from || date >= from) && (!through || date <= through) &&
      (!category || purchase.category === category) && (!target || names.some(name => name.includes(target))) &&
      (action !== 'returns' || !purchase.returned);
  }).sort((a, b) => field === 'date' ? b.date.localeCompare(a.date) : a[field].localeCompare(b[field]));
}

export function setupAssistant(actions) {
  const get = id => document.getElementById(id);
  const dialog = get('assistant-dialog');
  const form = get('assistant-form');
  const prompt = get('assistant-prompt');
  const send = get('assistant-send');
  const transcript = get('assistant-transcript');
  const status = get('assistant-status');
  const attach = get('assistant-attach');
  const picker = get('assistant-file-input');
  const attachmentList = get('assistant-attached-files');
  const launcher = get('open-assistant');
  const fullscreen = get('fullscreen-assistant');
  const isDictating = setupDictation({ dialog, mic: get('assistant-mic'), prompt, status, send });
  let minimizing = false;
  let messages = [];
  let request;
  let pending;
  let recentFiles = [];
  const draftFiles = [];

  function append(role, content) {
    const row = document.createElement(role === 'assistant' ? 'div' : 'p');
    row.className = 'assistant-message ' + role;
    if (role === 'assistant') formatReply(row, content);
    else row.textContent = content;
    transcript.append(row);
    transcript.scrollTop = transcript.scrollHeight;
    return row;
  }

  function showAttachments() {
    attachmentList.hidden = !draftFiles.length;
    attachmentList.replaceChildren();
    for (const [index, file] of draftFiles.entries()) {
      const item = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = name.title = file.name;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'assistant-icon-button assistant-remove-attachment';
      remove.textContent = '×';
      remove.setAttribute('aria-label', 'Remove ' + file.name);
      remove.disabled = Boolean(request);
      remove.addEventListener('click', () => {
        draftFiles.splice(index, 1);
        showAttachments();
        prompt.focus({ preventScroll: true });
        status.textContent = '';
      });
      item.append(name, remove);
      attachmentList.append(item);
    }
  }

  function respond(content, remember = false) {
    append('assistant', content);
    if (remember) messages.push({ role: 'assistant', content: content.slice(0, 2000) });
  }

  function offer(label, run, close = true) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button secondary';
    button.textContent = label;
    pending = button;
    transcript.append(button);
    button.addEventListener('click', async () => {
      if (send.disabled || button.disabled) return;
      if (isDictating()) {
        status.textContent = 'Finish dictating before continuing with this action.';
        return;
      }
      button.disabled = true;
      send.disabled = true;
      try {
        if (close) dialog.close();
        const result = await run();
        if (result) respond(result);
      } catch (error) {
        respond(error.message);
      } finally {
        send.disabled = false;
      }
    });
    transcript.scrollTop = transcript.scrollHeight;
  }

  function offerReceiptSave(files, label = 'Add to Receipt Library') {
    offer(label, async () => {
      const { saved, refunds, failed } = await actions.saveReceipts(files);
      if (refunds) respond(refunds === 1 ? 'One email added to Refunds.' : refunds + ' emails added to Refunds.');
      if (saved) respond(`${saved === 1 ? '1 receipt' : saved + ' receipts'} added to Receipt Library. Find them under Pending Receipts to review the purchase details.`);
      if (failed.length) {
        respond('Couldn’t save:\n' + failed.map(({ file, error }) => `${file.name} — ${error}`).join('\n'));
        offerReceiptSave(failed.map(({ file }) => file), 'Retry unsaved receipts');
      }
    }, false);
  }

  async function present(plan) {
    const { action } = plan;
    if (action === 'answer') {
      respond(plan.message || 'Try asking a question about PurchasePilot.', true);
      return;
    }
    if (action === 'import_receipts') {
      const files = [...new Set(plan.attachmentIndexes)].map(index => recentFiles[index - 1]);
      if (!files.length || !files.every(file => file && Object.hasOwn(RECEIPT_FILE_TYPES, fileExtension(file)))) {
        return respond('Which attached receipt files should I import? Choose a PDF, image, or .eml file.', true);
      }
      const question = files.length === 1 ? 'Would you like to add this receipt to your Receipt Library?' :
        'Would you like to add these receipts to your Receipt Library?';
      respond([plan.message?.trim(), question, files.map(file => file.name).join('\n')].filter(Boolean).join('\n\n'), true);
      return offerReceiptSave(files);
    }
    if (lookupActions.includes(action)) {
      const matches = matchingPurchases(await actions.getPurchases(), plan);
      if (!matches.length) return respond('No matching purchases found.', true);
      if (action === 'sum') {
        const cents = matches.reduce((total, purchase) => total + actions.purchaseSpending(purchase), 0);
        return respond(`${money(cents)} across ${matches.length} matching purchases after linked refunds.`);
      }
      const describe = purchase => {
        const deadline = action === 'returns' ? purchase.returnBy : action === 'warranties' ? purchase.warrantyEnd : null;
        return `${purchase.item} · ${purchase.store} · ${money(purchase.cents)} · ${dateLabel(purchase.date, true)}` +
          (deadline ? ` · Due ${dateLabel(deadline, true)}` : '');
      };
      if (['search', 'returns', 'warranties'].includes(action)) {
        return respond([`${matches.length} matching purchases${matches.length > 15 ? ' (first 15 shown)' : ''}`,
          ...matches.slice(0, 15).map(purchase => '- ' + describe(purchase))].join('\n'));
      }
      if (!plan.target?.trim() || matches.length !== 1) {
        respond('Which purchase do you mean? Include its item or store and purchase date.', true);
        return respond(matches.slice(0, 8).map(purchase => '- ' + describe(purchase)).join('\n'));
      }
      const purchase = matches[0];
      if (action === 'refund') {
        const labels = { open: 'Not returned', pending: 'Refund pending', received: 'Refund received' };
        if (!Object.hasOwn(labels, plan.status)) return respond('Which return or refund status should I set?', true);
        respond(`${describe(purchase)}\nNew status: ${labels[plan.status]}`);
        return offer('Save status', () => actions.refund(purchase, plan.status), false);
      }
      const labels = { edit: 'Review purchase changes', delete: 'Review deletion', detail: 'Open purchase details' };
      respond(describe(purchase));
      return offer(labels[action], () => actions[action](purchase, plan));
    }
    if (action === 'open' && plan.destination) return offer('Open ' + plan.destination, () => actions.open(plan.destination));
    if (action === 'export') return offer('Download purchase data', actions.export);
    if (action === 'add') return offer('Review new purchase', () => actions.add(plan));
    if (action === 'budget') return offer('Review budget', () => actions.budget(plan));
    respond('Please describe the PurchasePilot action you want to take.', true);
  }

  function showView(view, focus) {
    if (minimizing) return;
    const wasOpen = dialog.open;
    const scrollTop = transcript.scrollTop;
    const modal = view === 'fullscreen';
    if (wasOpen && view !== dialog.dataset.view) dialog.close();
    dialog.dataset.view = view;
    if (!dialog.open) {
      dialog.returnValue = '';
      if (modal) dialog.showModal();
      else dialog.show();
    }
    const fullscreenLabel = view === 'fullscreen' ? 'Exit full screen' : 'Full screen';
    fullscreen.setAttribute('aria-label', fullscreenLabel);
    fullscreen.title = fullscreenLabel;
    launcher.setAttribute('aria-expanded', 'true');
    focus.focus({ preventScroll: true });
    transcript.scrollTop = wasOpen ? scrollTop : transcript.scrollHeight;
  }

  async function minimize() {
    if (!dialog.open || minimizing) return;
    minimizing = true;
    let motion;
    try {
      if (dialog.dataset.view === 'sidebar' && !prefersReducedMotion()) {
        dialog.dataset.closing = '';
        dialog.inert = true;
        const style = getComputedStyle(dialog);
        motion = dialog.animate([{ transform: style.transform, opacity: style.opacity }, { transform: 'translateX(100%)', opacity: 0 }],
          { duration: 200, easing: 'cubic-bezier(.4,0,.8,.4)', fill: 'forwards' });
        await motion.finished.catch(() => {});
      }
      dialog.close('minimized');
      launcher.setAttribute('aria-expanded', 'false');
      launcher.focus({ preventScroll: true });
    } finally {
      motion?.cancel();
      dialog.inert = false;
      delete dialog.dataset.closing;
      minimizing = false;
    }
  }

  launcher.addEventListener('click', () => showView(actions.getDefaultView?.() || 'sidebar', prompt));
  fullscreen.addEventListener('click', () => showView(dialog.dataset.view === 'sidebar' ? 'fullscreen' : 'sidebar', fullscreen));
  get('close-assistant').addEventListener('click', minimize);
  dialog.addEventListener('close', () => {
    if (!dialog.open) {
      launcher.setAttribute('aria-expanded', 'false');
      if (dialog.returnValue !== 'minimized') request?.abort();
    }
  });
  picker.accept = SCOUT_FILE_ACCEPT;
  attach.addEventListener('click', () => picker.click());
  picker.addEventListener('change', () => {
    const files = Array.from(picker.files);
    picker.value = '';
    if (!files.length || !dialog.open || request) return;
    const extensions = SCOUT_FILE_ACCEPT.split(',');
    if (files.some(file => !extensions.includes('.' + fileExtension(file)) || !file.size)) {
      status.textContent = 'Choose a non-empty image, PDF, email, or text file.';
      return;
    }
    if (draftFiles.length + files.length > SCOUT_MAX_ATTACHMENTS ||
        [...draftFiles, ...files].reduce((size, file) => size + file.size, 0) > SCOUT_ATTACHMENT_LIMIT) {
      status.textContent = 'Attach up to six files totaling 20 MiB per message.';
      return;
    }
    draftFiles.push(...files);
    showAttachments();
    status.textContent = '';
    prompt.focus({ preventScroll: true });
  });
  function dismiss(event) {
    event.preventDefault();
    if (dialog.dataset.view === 'fullscreen') {
      showView('sidebar', fullscreen);
    } else {
      void minimize();
    }
  }
  dialog.addEventListener('cancel', dismiss);
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Escape' && dialog.dataset.view === 'sidebar') dismiss(event);
  });
  prompt.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    if (!event.repeat) form.requestSubmit();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const typed = prompt.value.trim();
    const files = [...draftFiles];
    if ((!typed && !files.length) || send.disabled || isDictating()) return;
    const content = typed || 'Describe what you see in the attached files.';
    if (pending) pending.disabled = true;
    const controller = new AbortController();
    request = controller;
    send.disabled = true;
    attach.disabled = true;
    showAttachments();
    status.textContent = files.length ? 'Reading attachments…' : 'Thinking…';
    const row = append('user', [typed, ...files.map(file => 'Attached: ' + file.name)].filter(Boolean).join('\n'));
    prompt.value = '';
    const next = [...messages, { role: 'user', content }].slice(-11);
    try {
      const payload = { messages: next, recentFiles: files.length ? [] : recentFiles.map(file => file.name) };
      let body;
      if (files.length) {
        body = new FormData();
        body.set('payload', JSON.stringify(payload));
        for (const file of files) body.append('files', await scoutAttachment(file), file.name);
      } else body = JSON.stringify(payload);
      const response = await fetchAccountData('/api/assistant', {
        method: 'POST', signal: controller.signal,
        headers: files.length ? undefined : { 'Content-Type': 'application/json' },
        body,
      });
      const plan = await response.json();
      if (!response.ok) throw new Error(plan.error);
      if (!controller.signal.aborted) {
        messages = next;
        if (files.length) recentFiles = files;
        draftFiles.length = 0;
        await present(plan);
      }
    } catch (error) {
      if (!controller.signal.aborted) respond(error.message || 'The assistant could not finish this request.');
    } finally {
      if (messages !== next) {
        row.remove();
        if (!prompt.value) prompt.value = typed;
      }
      request = undefined;
      send.disabled = false;
      attach.disabled = false;
      showAttachments();
      status.textContent = '';
    }
  });
}
