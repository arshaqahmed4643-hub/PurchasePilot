import { dateLabel, needsPurchaseName, purchaseLabel, today } from './model.js';
import { downloadSensitive, fetchAccountData, requireSensitiveAccess } from './account-session.js';
import { coverageTerm, expirationFromTerm } from './receipt-date.js';

export function setupCoverage({ make, getPurchases, onChange, openPurchase }) {
  const get = id => document.getElementById(id);
  const dialog = get('coverage-dialog');
  const form = get('coverage-form');
  const fields = get('coverage-fields');
  const picker = get('coverage-upload');
  const feedback = get('coverage-feedback');
  const submit = get('save-coverage');
  const excerpts = get('coverage-excerpts');
  const download = get('coverage-download');
  const expirationHint = get('coverage-expiration-hint');
  const savedPlan = get('coverage-saved-plan');
  const savedReceipt = get('coverage-saved-receipt');
  download.addEventListener('click', downloadSensitive);
  const names = ['plan', 'provider', 'product', 'term', 'planNumber', 'orderNumber', 'purchased', 'starts', 'ends', 'purchaseId'];
  let records = [];
  let loaded = false;
  let editing;
  let file;
  let sourceReceiptId;
  let scanVersion = 0;
  let saving = false;
  let calculateExpiration = false;
  let endBase;
  let estimate;
  let preferredPurchaseId;
  let closeReceiptLibrary;

  const fileUrl = id => '/api/coverage/' + encodeURIComponent(id) + '/file';

  async function request(url, options) {
    const response = await fetchAccountData(url, options);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result;
  }

  function render() {
    const list = get('coverage-list');
    list.replaceChildren();
    if (!records.length) {
      list.append(make('p', '', 'Import a protection plan confirmation to track its coverage here.'));
      return;
    }
    for (const record of records) {
      const purchase = getPurchases().find(item => item.id === record.purchaseId);
      const entry = make('article', 'coverage-entry');
      const description = make('div');
      const dates = record.ends
        ? (record.endEstimated ? 'Estimated expiration ' : record.ends < today() ? 'Expired ' : 'Expires ') + dateLabel(record.ends, true)
        : 'Expiration date not set';
      description.append(make('h3', '', record.plan),
        make('p', '', [record.provider, record.term, dates].filter(Boolean).join(' · ')),
        make('p', '', purchase ? purchaseLabel(purchase) : [record.product, 'No linked purchase'].filter(Boolean).join(' · ')));
      const actions = make('div', 'coverage-entry-actions');
      const edit = make('button', 'button secondary', 'Edit coverage');
      edit.type = 'button';
      edit.addEventListener('click', () => open(record));
      const original = make('a', 'button secondary', 'Download confirmation');
      original.href = fileUrl(record.id);
      original.download = record.name;
      original.addEventListener('click', downloadSensitive);
      actions.append(edit, original);
      if (purchase) {
        const view = make('button', 'button secondary', 'View purchase');
        view.type = 'button';
        view.addEventListener('click', () => openPurchase(purchase.id));
        actions.append(view);
      }
      entry.append(description, actions);
      list.append(entry);
    }
  }

  function fillDetails(details, purchaseId) {
    const select = form.elements.purchaseId;
    const purchases = getPurchases();
    select.replaceChildren(new Option('Link later', ''));
    for (const item of [...purchases].sort((a, b) => b.date.localeCompare(a.date))) {
      select.add(new Option([purchaseLabel(item), item.store, dateLabel(item.date, true)].join(' · '), item.id));
    }
    for (const name of names) form.elements.namedItem(name).value = details[name] || '';
    // Older records can still be reviewed after the linked purchase has been deleted.
    select.value = purchases.some(item => item.id === purchaseId) ? purchaseId : '';
    const protectedPurchase = purchases.find(item => item.id === select.value);
    if (!details.product && protectedPurchase && !needsPurchaseName(protectedPurchase)) {
      form.elements.product.value = purchaseLabel(protectedPurchase).slice(0, 160);
    }
    endBase = details.endBase;
    calculateExpiration = !details.endConflict && (!details.ends || details.endEstimated === true);
    updateExpiration();
    if (details.endConflict) expirationHint.textContent = 'The confirmation lists conflicting dates. Review it and enter the expiration.';
    else if (details.ends && !details.endEstimated && !editing) expirationHint.textContent = 'Expiration date found in the confirmation.';
  }

  function updateExpiration() {
    if (!calculateExpiration) {
      estimate = undefined;
      return;
    }
    const { starts, purchased, term, purchaseId, ends } = form.elements;
    const linkedDate = getPurchases().find(item => item.id === purchaseId.value)?.date;
    estimate = expirationFromTerm({ starts: starts.value, purchased: purchased.value, term: term.value }, linkedDate, endBase);
    ends.value = estimate?.ends || '';
    expirationHint.textContent = estimate
      ? `Estimated from the ${estimate.source} (${dateLabel(estimate.base, true)}) and the stated term.`
      : coverageTerm(term.value) ? 'Add a plan purchase or start date, or link a purchase, to estimate expiration.' : '';
  }

  function open(record, receiptId, { purchaseId, fromLibrary = false, closeLibrary } = {}) {
    editing = record;
    file = undefined;
    sourceReceiptId = receiptId;
    preferredPurchaseId = purchaseId;
    closeReceiptLibrary = closeLibrary;
    calculateExpiration = false;
    endBase = estimate = undefined;
    scanVersion++;
    form.reset();
    const target = purchaseId && getPurchases().find(item => item.id === purchaseId);
    get('coverage-dialog-title').textContent = record ? 'Edit Coverage' : target ? 'Add Coverage' : 'Import Coverage';
    get('back-coverage').hidden = !fromLibrary;
    get('coverage-sources').hidden = Boolean(record || receiptId);
    get('coverage-target').hidden = !target;
    get('coverage-target').textContent = target ? 'Protected purchase: ' + purchaseLabel(target) : '';
    get('coverage-saved-source').hidden = !target || !records.length;
    savedPlan.replaceChildren(new Option('Select a saved plan', ''));
    for (const plan of records) {
      const linked = getPurchases().find(item => item.id === plan.purchaseId);
      savedPlan.add(new Option([plan.plan, linked && 'Linked to ' + purchaseLabel(linked)].filter(Boolean).join(' · '), plan.id));
    }
    get('coverage-receipt-source').hidden = !target;
    get('coverage-receipt-picker').hidden = true;
    get('coverage-check-current').hidden = !target || !(target.receiptEmailId ||
      (target.receiptFileType === 'application/pdf' && target.receiptImageId));
    picker.disabled = Boolean(record || receiptId);
    feedback.textContent = '';
    expirationHint.textContent = '';
    get('coverage-match').textContent = '';
    excerpts.hidden = true;
    excerpts.open = false;
    get('coverage-text').textContent = '';
    download.hidden = !record;
    if (record) {
      download.href = fileUrl(record.id);
      download.download = record.name;
      fillDetails(record, purchaseId || record.purchaseId);
      if (purchaseId && record.purchaseId && record.purchaseId !== purchaseId) {
        feedback.textContent = 'Saving will move this plan from its current purchase to the selected purchase.';
      }
    }
    submit.disabled = fields.disabled = fields.hidden = !record;
    if (!dialog.open) dialog.showModal();
  }

  function showExtracted(extracted) {
    const { suggestedPurchaseId, excerpts: text } = extracted;
    fillDetails(extracted, preferredPurchaseId);
    const suggestion = getPurchases().find(item => item.id === suggestedPurchaseId);
    const match = get('coverage-match');
    if (suggestion && !preferredPurchaseId) {
      const use = make('button', 'link-button', 'Link suggested purchase');
      use.type = 'button';
      use.addEventListener('click', () => {
        form.elements.purchaseId.value = suggestion.id;
        match.textContent = '';
        endBase = undefined;
        updateExpiration();
      });
      match.replaceChildren('Suggested purchase: ' + purchaseLabel(suggestion) + ' (' + dateLabel(suggestion.date, true) + '). ', use);
    }
    excerpts.hidden = !text;
    get('coverage-text').textContent = text || '';
    feedback.textContent = text
      ? 'Review the plan details and expiration before saving.'
      : 'No readable confirmation text was found. You can enter the details and keep the original file.';
    submit.disabled = fields.disabled = fields.hidden = false;
    form.elements.plan.focus();
  }

  picker.addEventListener('change', async () => {
    const version = ++scanVersion;
    const candidate = picker.files[0];
    file = undefined;
    submit.disabled = fields.disabled = fields.hidden = true;
    excerpts.hidden = true;
    get('coverage-match').textContent = '';
    feedback.textContent = '';
    if (!candidate) return;
    feedback.textContent = 'Reading the confirmation…';
    try {
      const body = new FormData();
      body.append('file', candidate);
      const extracted = await request('/api/coverage/scan', { method: 'POST', body });
      if (!dialog.open || version !== scanVersion) return;
      file = candidate;
      showExtracted(extracted);
    } catch (error) {
      if (dialog.open && version === scanVersion) feedback.textContent = error.message || 'Could not read the confirmation.';
      if (dialog.open && version === scanVersion) picker.value = '';
    }
  });

  for (const name of ['starts', 'purchased', 'term', 'purchaseId']) {
    form.elements.namedItem(name).addEventListener('input', () => {
      if (name !== 'term') endBase = undefined;
      if (name === 'purchaseId' && !form.elements.product.value.trim()) {
        const purchase = getPurchases().find(item => item.id === form.elements.purchaseId.value);
        if (purchase && !needsPurchaseName(purchase)) form.elements.product.value = purchaseLabel(purchase).slice(0, 160);
      }
      updateExpiration();
    });
  }
  form.elements.ends.addEventListener('input', () => {
    calculateExpiration = false;
    estimate = undefined;
    expirationHint.textContent = '';
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || (!editing && !file && !sourceReceiptId)) return;
    const data = new FormData(form);
    const details = JSON.stringify({ ...Object.fromEntries(data), endEstimated: Boolean(estimate), endBase: estimate?.base });
    if (file) {
      data.append('file', file);
      data.append('details', details);
    }
    saving = submit.disabled = picker.disabled = fields.disabled = true;
    get('coverage-sources').inert = true;
    for (const id of ['close-coverage', 'coverage-cancel']) get(id).disabled = true;
    feedback.textContent = 'Saving coverage…';
    try {
      const url = editing ? '/api/coverage/' + encodeURIComponent(editing.id) :
        sourceReceiptId ? '/api/coverage/receipt/' + encodeURIComponent(sourceReceiptId) : '/api/coverage';
      const saved = await request(url, file ? { method: 'POST', body: data } : {
        method: editing ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: details,
      });
      records = records.some(record => record.id === saved.id)
        ? records.map(record => record.id === saved.id ? saved : record)
        : [saved, ...records];
      get('coverage-status').textContent = 'Coverage saved.';
      dialog.close();
      render();
      onChange();
    } catch (error) {
      feedback.textContent = error.message || 'Could not save coverage.';
    } finally {
      saving = submit.disabled = fields.disabled = false;
      get('coverage-sources').inert = false;
      picker.disabled = Boolean(editing || sourceReceiptId);
      for (const id of ['close-coverage', 'coverage-cancel']) get(id).disabled = false;
    }
  });

  get('import-coverage').addEventListener('click', () => open());
  for (const id of ['coverage-cancel', 'back-coverage']) get(id).addEventListener('click', () => dialog.close());
  get('close-coverage').addEventListener('click', () => {
    dialog.close();
    closeReceiptLibrary?.();
  });
  dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });

  savedPlan.addEventListener('change', () => {
    const plan = records.find(record => record.id === savedPlan.value);
    if (plan) open(plan, undefined, { purchaseId: preferredPurchaseId });
  });
  get('coverage-find-receipts').addEventListener('click', async () => {
    const version = scanVersion;
    const button = get('coverage-find-receipts');
    button.disabled = true;
    try {
      if (!await requireSensitiveAccess('library') || !dialog.open || version !== scanVersion) return;
      const receipts = await request('/api/receipts');
      if (!dialog.open || version !== scanVersion) return;
      const purchase = getPurchases().find(item => item.id === preferredPurchaseId);
      const used = new Set([purchase?.receiptImageId, purchase?.receiptEmailId, ...records.map(plan => plan.sourceReceiptId)]);
      const candidates = receipts.filter(receipt => ['application/pdf', 'message/rfc822'].includes(receipt.type) && !used.has(receipt.id));
      savedReceipt.replaceChildren(new Option('Select a saved confirmation', ''));
      for (const receipt of candidates) savedReceipt.add(new Option(receipt.name, receipt.id));
      get('coverage-receipt-picker').hidden = !candidates.length;
      if (candidates.length) savedReceipt.focus();
      else feedback.textContent = 'No other saved PDFs or emails are available. Upload the confirmation or select a saved protection plan.';
    } catch (error) {
      if (dialog.open && version === scanVersion) feedback.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
  savedReceipt.addEventListener('change', () => {
    if (savedReceipt.value) void readSavedConfirmation(savedReceipt.value, preferredPurchaseId);
  });
  get('coverage-check-current').addEventListener('click', async () => {
    const purchase = getPurchases().find(item => item.id === preferredPurchaseId);
    const id = purchase?.receiptEmailId || (purchase?.receiptFileType === 'application/pdf' && purchase.receiptImageId);
    const version = scanVersion;
    if (id && await requireSensitiveAccess('library') && dialog.open && scanVersion === version) {
      await readSavedConfirmation(id, purchase.id, false);
    }
  });

  async function readSavedConfirmation(id, purchaseId, manual = Boolean(purchaseId)) {
    open(undefined, id, { purchaseId });
    const version = scanVersion;
    feedback.textContent = 'Checking the saved confirmation for coverage…';
    try {
      const response = await fetchAccountData('/api/coverage/receipt/' + encodeURIComponent(id));
      const extracted = await response.json();
      if (!dialog.open || version !== scanVersion) return;
      if (response.status === 422 && manual) {
        showExtracted({});
        feedback.textContent = 'The plan details couldn’t be read automatically. Enter them to link the saved confirmation.';
      } else if (response.status === 422 && purchaseId) {
        open(undefined, undefined, { purchaseId });
        feedback.textContent = 'This receipt doesn’t show a protection plan. Upload the separate confirmation or choose saved coverage.';
      } else if (!response.ok) {
        feedback.textContent = extracted.error;
      } else if (extracted.existing) {
        open(extracted.existing, undefined, { purchaseId });
      } else {
        showExtracted(extracted);
      }
    } catch (error) {
      if (dialog.open && version === scanVersion) feedback.textContent = error.message || 'Could not read the confirmation.';
    }
  }

  return {
    async refresh() {
      try {
        records = await request('/api/coverage');
        loaded = true;
      }
      catch { get('coverage-status').textContent = 'Could not load protection plans.'; }
      render();
    },
    render,
    list: () => records,
    isLoaded: () => loaded,
    openForPurchase(purchaseId) {
      if (!dialog.open) open(undefined, undefined, { purchaseId });
    },
    async openFromReceipt(id) {
      if (dialog.open || !await requireSensitiveAccess('library') || dialog.open) return;
      await readSavedConfirmation(id);
    },
    async openById(id, options) {
      const record = records.find(item => item.id === id);
      if (record && await requireSensitiveAccess() && !dialog.open) open(record, undefined, options);
    },
  };
}
