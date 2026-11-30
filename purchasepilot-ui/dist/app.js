import { STORAGE_KEY, CATEGORIES, today, daysUntil, money, dateLabel, centsFromInput, validatePurchase, isRecord } from './model.js';
import { receiptImageUrl, setupReceiptLibrary } from './receipt-library.js';
import { setupPolicyDocuments } from './policy-documents.js';

const $ = id => document.getElementById(id);
const form = $('receipt-form');
const receiptDialog = $('receipt-dialog');
const detailDialog = $('detail-dialog');
const policies = setupPolicyDocuments(make);
let purchases = [];
let editingId = null;
let receiptImageId;
let currentView = 'overview';
let noticeTimer;
let purchaseVersion;
let saving = false;
const returnStatuses = {
  open: 'Not returned',
  pending: 'Returned · Refund pending',
  received: 'Returned · Refund received',
};

async function load() {
  try {
    const response = await fetch('/api/purchases');
    if (!response.ok) throw new Error('Could not read purchases');
    const data = await response.json();
    const version = response.headers.get('ETag');
    if (!Array.isArray(data) || !data.every(isRecord) || !version) throw new Error('Invalid saved data');
    purchaseVersion = version;
    purchases = data;
  } catch {
    purchaseVersion = undefined;
    showNotice('Saved purchases could not be loaded. Reopen PurchasePilot to try again.', true, false);
    return;
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const legacyPurchases = JSON.parse(raw);
    if (!Array.isArray(legacyPurchases) || !legacyPurchases.every(isRecord)) throw new Error('Invalid browser purchases');
    const savedIds = new Set(purchases.map(purchase => purchase.id));
    const missing = legacyPurchases.filter(purchase => !savedIds.has(purchase.id));
    if (missing.length && !await persist([...purchases, ...missing])) return;
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    showNotice('Earlier browser purchases could not be imported.', true, false);
  }
}

async function persist(next) {
  if (!purchaseVersion || saving) return false;
  saving = true;
  try {
    const response = await fetch('/api/purchases', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'If-Match': purchaseVersion },
      body: JSON.stringify(next),
    });
    if (response.status === 412) {
      showNotice('Purchases changed in another window. Reopen PurchasePilot before saving again.', true, false);
      return false;
    }
    if (!response.ok) throw new Error('Could not save purchases');
    purchaseVersion = response.headers.get('ETag');
    purchases = next;
    return true;
  } catch {
    showNotice('PurchasePilot could not save your changes. Please try again.', true);
    return false;
  } finally {
    saving = false;
  }
}

function showNotice(message, error = false, autoHide = true) {
  const el = $('notice');
  clearTimeout(noticeTimer);
  el.textContent = message;
  el.classList.toggle('error', error);
  el.hidden = false;
  if (autoHide) noticeTimer = setTimeout(() => { el.hidden = true; }, 5500);
}

function countLabel(count) { return `${count} ${count === 1 ? 'item' : 'items'}`; }
function purchaseSort(a, b) { return b.date.localeCompare(a.date) || b.id.localeCompare(a.id); }
function iconFor(category) { return ({ Electronics: '▣', Clothing: '◈', Home: '⌂', Groceries: '♧', Health: '✚', Other: '▤' })[category] || '▤'; }

function returnStatus(p) {
  return p.returned ? p.refundStatus || 'pending' : 'open';
}

function deadlineTiming(deadline) {
  const days = daysUntil(deadline);
  const count = Math.abs(days);
  const duration = `${count} ${count === 1 ? 'day' : 'days'}`;
  if (days < 0) return `${duration} overdue`;
  return days === 0 ? 'Due today' : `${duration} left`;
}

function make(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function renderStats() {
  const month = today().slice(0, 7);
  const thisMonth = purchases.filter(p => p.date.startsWith(month));
  $('month-spend').textContent = money(thisMonth.reduce((sum, p) => sum + p.cents, 0));
  $('month-count').textContent = `${thisMonth.length} ${thisMonth.length === 1 ? 'purchase' : 'purchases'}`;
  $('returns-count').textContent = countLabel(purchases.filter(p => !p.returned && p.returnBy && daysUntil(p.returnBy) >= 0 && daysUntil(p.returnBy) <= 7).length);
  $('warranties-count').textContent = countLabel(purchases.filter(p => p.warrantyEnd && daysUntil(p.warrantyEnd) >= 0).length);
}

function eligiblePurchases() {
  if (currentView === 'returns') {
    return purchases.filter(p => p.returnBy || p.returned).sort((a, b) =>
      Number(a.returned) - Number(b.returned) ||
      (a.returnBy || '9999-12-31').localeCompare(b.returnBy || '9999-12-31') ||
      purchaseSort(a, b));
  }
  if (currentView === 'warranties') {
    const currentDay = today();
    return purchases.filter(p => p.warrantyEnd).sort((a, b) => {
      const aExpired = a.warrantyEnd < currentDay;
      const bExpired = b.warrantyEnd < currentDay;
      if (aExpired !== bExpired) return Number(aExpired) - Number(bExpired);
      const byExpiration = a.warrantyEnd.localeCompare(b.warrantyEnd);
      return (aExpired ? -byExpiration : byExpiration) || purchaseSort(a, b);
    });
  }
  return [...purchases].sort(purchaseSort);
}

function renderTable() {
  const rows = $('purchase-rows');
  rows.replaceChildren();
  const isReturns = currentView === 'returns';
  const isWarranties = currentView === 'warranties';
  const isPurchases = currentView === 'purchases';
  const isTrackingView = isReturns || isWarranties;
  const eligible = eligiblePurchases();
  const query = $('purchase-search').value.trim().toLowerCase();
  const category = $('category-filter').value;
  const visible = currentView === 'overview' ? eligible.slice(0, 5) : eligible.filter(p =>
    (!query || `${p.item} ${p.store}`.toLowerCase().includes(query)) &&
    (!category || p.category === category));
  const totalLabel = eligible.length === 1 ? 'purchase' : 'purchases';
  const count = isPurchases && visible.length !== eligible.length ? `${visible.length} of ${eligible.length}` : eligible.length;
  $('purchase-total').textContent = eligible.length ? `${count} ${totalLabel}` : '';
  $('table-wrap').hidden = visible.length === 0;
  $('empty-purchases').hidden = isTrackingView || purchases.length !== 0;
  $('empty-returns').hidden = !isReturns || eligible.length !== 0;
  $('empty-warranties').hidden = !isWarranties || eligible.length !== 0;
  const hasRecords = (isTrackingView ? eligible.length : purchases.length) > 0;
  $('no-matches').hidden = !hasRecords || visible.length !== 0;
  $('purchase-filters').hidden = currentView === 'overview' || !hasRecords;
  $('purchase-date-heading').textContent = isReturns ? 'Return deadline' : isWarranties ? 'Warranty expiration' : 'Purchased';
  $('purchase-category-heading').hidden = !isPurchases;
  const statusHeading = $('purchase-status-heading');
  statusHeading.hidden = !isTrackingView;
  statusHeading.textContent = isReturns ? 'Return status' : 'Warranty status';
  for (const p of visible) {
    const tr = document.createElement('tr');
    const itemCell = document.createElement('td');
    const item = make('button', 'item-button');
    item.type = 'button'; item.dataset.open = p.id;
    item.append(make('span', 'item-icon', iconFor(p.category)), make('span', '', p.item));
    itemCell.append(item);
    const store = make('td', '', p.store);
    const date = make('td', '', dateLabel(isReturns ? p.returnBy : isWarranties ? p.warrantyEnd : p.date, true));
    if (isReturns && p.returnBy && !p.returned) {
      date.append(make('small', 'return-timing', deadlineTiming(p.returnBy)));
    }
    const amount = make('td', 'amount', money(p.cents));
    const actionCell = make('td', isWarranties ? 'row-action warranty-actions' : 'row-action');
    const action = make('button', 'link-button', isReturns ? 'Manage' : 'View');
    action.type = 'button'; action.dataset.open = p.id;
    action.setAttribute('aria-label', `${action.textContent} ${p.item}`);
    actionCell.append(action);
    if (isWarranties && p.receiptImageId) {
      const receipt = make('button', 'link-button', 'View receipt');
      receipt.type = 'button';
      receipt.dataset.open = p.id;
      receipt.dataset.showReceipt = '';
      receipt.setAttribute('aria-label', `View receipt photo for ${p.item}`);
      actionCell.append(receipt);
    }
    tr.append(itemCell, store, date, amount, actionCell);
    if (isPurchases) tr.insertBefore(make('td', '', p.category), date);
    if (isReturns) tr.insertBefore(make('td', '', returnStatuses[returnStatus(p)]), actionCell);
    if (isWarranties) {
      const days = daysUntil(p.warrantyEnd);
      const status = days < 0 ? 'Expired' : days === 0 ? 'Expires today' : 'Active';
      tr.insertBefore(make('td', '', status), actionCell);
    }
    rows.append(tr);
  }
}

function renderCategories() {
  const host = $('category-summary'); host.replaceChildren();
  if (!purchases.length) { host.append(make('p', 'muted-text', 'Your category totals will appear when you add a receipt.')); return; }
  const totals = new Map(CATEGORIES.map(category => [category, 0]));
  purchases.forEach(p => totals.set(p.category, totals.get(p.category) + p.cents));
  const entries = [...totals].filter(([, cents]) => cents > 0).sort((a, b) => b[1] - a[1]);
  const max = entries[0][1];
  for (const [category, cents] of entries) {
    const row = make('div', 'category-row');
    const track = make('div', 'category-track');
    const fill = make('div', 'category-fill');
    fill.style.width = `${Math.round(cents / max * 100)}%`;
    track.append(fill);
    row.append(make('span', '', category), track, make('span', 'category-money', money(cents)));
    host.append(row);
  }
}

function renderReminders() {
  for (const [hostId, field, empty] of [['return-list', 'returnBy', 'No upcoming return deadlines.'], ['warranty-list', 'warrantyEnd', 'No active warranty dates saved.']]) {
    const host = $(hostId); host.replaceChildren();
    const matches = purchases.filter(p => p[field] && daysUntil(p[field]) >= 0 && (field !== 'returnBy' || !p.returned)).sort((a, b) => a[field].localeCompare(b[field])).slice(0, 4);
    if (!matches.length) { host.append(make('p', 'muted-text', empty)); continue; }
    for (const p of matches) {
      const button = make('button', 'reminder'); button.type = 'button'; button.dataset.open = p.id;
      const copy = make('span', 'reminder-copy');
      const date = make('small', '', dateLabel(p[field], true));
      const days = daysUntil(p[field]);
      date.append(make('span', 'due', days === 0 ? 'Today' : `${days} ${days === 1 ? 'day' : 'days'} left`));
      copy.append(make('strong', '', p.item), date);
      button.append(make('span', 'reminder-icon', iconFor(p.category)), copy);
      host.append(button);
    }
  }
}

function render() { renderStats(); renderTable(); renderCategories(); renderReminders(); }

function setView(view) {
  if (!['overview', 'purchases', 'returns', 'warranties', 'policies', 'settings'].includes(view)) view = 'overview';
  currentView = view;
  const isPurchaseList = ['purchases', 'returns', 'warranties'].includes(view);
  const titles = { overview: ['Your purchases, organized.', 'Keep receipts, deadlines, and warranties in one place.'], purchases: ['Purchases', 'Find purchases and manage their receipts.'], returns: ['Returns', 'Track return deadlines and refunds.'], warranties: ['Warranties', 'Check expiration dates and find your original receipts.'], policies: ['Policy Documents', 'Save return policies, warranties, and card benefit guides as PDFs.'], settings: ['Settings', 'How your receipt data is stored.'] };
  $('page-title').textContent = titles[view][0]; $('page-subtitle').textContent = titles[view][1];
  $('purchases-title').textContent = view === 'returns' ? 'Tracked returns' : view === 'warranties' ? 'Tracked warranties' : view === 'purchases' ? 'Purchase history' : 'Recent purchases';
  $('settings-panel').hidden = view !== 'settings';
  $('policy-panel').hidden = view !== 'policies';
  const hidePurchases = view === 'settings' || view === 'policies';
  document.querySelector('.heading-actions').hidden = view === 'policies';
  document.querySelector('.stats').hidden = hidePurchases || isPurchaseList;
  document.querySelector('.content-grid').hidden = hidePurchases;
  document.querySelector('.content-grid').classList.toggle('purchase-list-view', isPurchaseList);
  document.querySelector('.category-panel').hidden = isPurchaseList;
  document.querySelector('.right-column').hidden = isPurchaseList;
  const filters = $('purchase-filters');
  if (view === 'purchases') $('table-wrap').before(filters);
  else $('no-matches').after(filters);
  for (const link of document.querySelectorAll('[data-view]')) { const active = link.dataset.view === view; link.classList.toggle('active', active); if (active) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current'); }
  renderTable();
}

function openForm(p = null, image = null, fields = null) {
  editingId = p?.id || null;
  receiptImageId = p?.receiptImageId || image?.id;
  form.reset(); $('form-error').hidden = true;
  policies.renderEditor(p);
  form.elements.date.value = p?.date || fields?.date || (image ? '' : today());
  form.elements.date.max = today();
  if (p) for (const field of ['store', 'item', 'category', 'payment', 'returnBy', 'warrantyEnd', 'notes']) form.elements.namedItem(field).value = p[field] || '';
  form.elements.amount.value = p ? (p.cents / 100).toFixed(2) : fields?.amount || '';
  if (fields?.store) form.elements.store.value = fields.store;
  if (fields) form.elements.namedItem('item').value = fields.store ? `Receipt from ${fields.store}` : 'Scanned receipt';
  $('receipt-form-options').open = !fields;
  $('receipt-form-guidance').textContent = fields ?
    'Check the suggested store, date, and total before saving. You can rename the receipt or add details.' :
    'Enter the details from your purchase.';
  const photoDetails = $('receipt-form-photo');
  const photo = $('receipt-form-photo-image');
  photoDetails.hidden = !receiptImageId;
  photoDetails.open = false;
  if (receiptImageId) photo.src = receiptImageUrl(receiptImageId);
  else photo.removeAttribute('src');
  $('dialog-title').textContent = p ? 'Edit Receipt' : fields ? 'Review Receipt' : 'Add Receipt Manually';
  $('save-button').textContent = p ? 'Save Changes' : 'Save Receipt';
  receiptDialog.showModal();
  const missing = fields && ['store', 'date', 'amount'].find(name => !form.elements.namedItem(name).value);
  form.elements.namedItem(missing || 'store').focus();
}

function closeForm() {
  if (saving) return;
  receiptDialog.close();
  editingId = null;
}

function formData() {
  const data = Object.fromEntries(new FormData(form).entries());
  for (const field of ['store', 'item', 'payment', 'notes']) data[field] = (data[field] || '').trim();
  return data;
}

async function saveForm(event) {
  event.preventDefault();
  if (saving) return;
  const data = formData();
  const error = validatePurchase(data);
  if (error) { $('form-error').textContent = error; $('form-error').hidden = false; const missing = [...form.querySelectorAll('[required]')].find(input => !input.value.trim()); if (missing) missing.focus(); return; }
  const previous = purchases.find(p => p.id === editingId);
  const record = { ...previous, id: editingId || (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`), store: data.store, item: data.item, date: data.date, cents: centsFromInput(data.amount), category: data.category, payment: data.payment, returnBy: data.returnBy, warrantyEnd: data.warrantyEnd, notes: data.notes, returned: previous?.returned || false, ...(receiptImageId && { receiptImageId }) };
  const policyDocumentIds = policies.selectedIds(previous?.policyDocumentIds);
  if (policyDocumentIds.length) record.policyDocumentIds = policyDocumentIds;
  else delete record.policyDocumentIds;
  const next = editingId ? purchases.map(p => p.id === editingId ? record : p) : [record, ...purchases];
  const wasEditing = !!editingId;
  if (!await persist(next)) {
    const notice = $('notice');
    $('form-error').textContent = !notice.hidden && notice.classList.contains('error') ?
      notice.textContent : 'Could not save this receipt. Please try again.';
    $('form-error').hidden = false;
    return;
  }
  closeForm(); detailDialog.close(); render();
  showNotice(wasEditing ? 'Receipt updated successfully.' : 'Receipt added successfully.');
}

function detailField(label, value, full = false) {
  const field = make('div', `detail-field${full ? ' full' : ''}`);
  field.append(make('small', '', label), make('strong', '', value || '—'));
  return field;
}

function returnStatusForm(p) {
  const form = make('form', 'return-status-form');
  const controls = make('div', 'return-status-controls form-grid');
  const label = make('label', '', 'Return and refund status');
  const select = make('select');
  for (const [value, text] of Object.entries(returnStatuses)) {
    const option = make('option', '', text);
    option.value = value;
    select.append(option);
  }
  let savedStatus = returnStatus(p);
  select.value = savedStatus;
  const save = make('button', 'button secondary', 'Save Status');
  save.type = 'submit';
  save.disabled = true;
  const feedback = make('p', 'return-feedback');
  feedback.setAttribute('role', 'status');
  select.addEventListener('change', () => {
    save.disabled = select.value === savedStatus;
    feedback.textContent = '';
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || select.value === savedStatus) return;
    const status = select.value;
    const next = purchases.map(item => {
      if (item.id !== p.id) return item;
      const updated = { ...item, returned: status !== 'open' };
      if (updated.returned) updated.refundStatus = status;
      else delete updated.refundStatus;
      return updated;
    });
    select.disabled = save.disabled = true;
    feedback.textContent = 'Saving status…';
    if (await persist(next)) {
      savedStatus = status;
      render();
      feedback.textContent = 'Status saved.';
    } else {
      const notice = $('notice');
      feedback.textContent = notice.classList.contains('error') && !notice.hidden ?
        notice.textContent : 'Could not save the return status. Please try again.';
    }
    select.disabled = false;
    save.disabled = select.value === savedStatus;
  });
  label.append(select);
  controls.append(label, save);
  form.append(controls, feedback);
  return form;
}

function openDetail(id, showReceipt = false) {
  const p = purchases.find(item => item.id === id); if (!p) return;
  const host = $('detail-content'); host.replaceChildren();
  const body = make('div', 'detail-body');
  const title = make('h2', '', p.item); title.id = 'detail-title';
  const fields = make('div', 'detail-grid');
  fields.append(detailField('Total', money(p.cents)), detailField('Purchase date', dateLabel(p.date, true)), detailField('Category', p.category), detailField('Payment method', p.payment), detailField('Return deadline', p.returnBy ? dateLabel(p.returnBy, true) : ''), detailField('Warranty expiration', p.warrantyEnd ? dateLabel(p.warrantyEnd, true) : ''), detailField('Notes', p.notes, true));
  body.append(title, make('p', 'detail-store', p.store), fields, returnStatusForm(p));
  const linkedPolicies = policies.linkedDocuments(p);
  if (linkedPolicies) body.append(linkedPolicies);
  let photo;
  if (p.receiptImageId) {
    photo = make('img', 'receipt-photo');
    photo.src = receiptImageUrl(p.receiptImageId);
    photo.alt = 'Original receipt photo';
    photo.tabIndex = -1;
    body.append(photo);
  }
  const actions = make('div', 'detail-actions');
  const close = make('button', 'button secondary', 'Close'); close.type = 'button'; close.addEventListener('click', () => detailDialog.close());
  const edit = make('button', 'button primary', 'Edit'); edit.type = 'button'; edit.addEventListener('click', () => { if (!saving) { detailDialog.close(); openForm(p); } });
  const remove = make('button', 'button danger', 'Delete'); remove.type = 'button'; remove.addEventListener('click', () => { if (!saving) deletePurchase(p); });
  actions.append(close, edit, remove); host.append(body, actions); detailDialog.showModal();
  if (showReceipt) photo?.focus();
}

function deletePurchase(p) {
  const host = $('detail-content'); host.replaceChildren();
  const body = make('div', 'detail-body');
  const title = make('h2', '', 'Delete receipt?'); title.id = 'detail-title';
  body.append(title, make('p', 'detail-store', `Remove “${p.item}” from ${p.store}? This cannot be undone.`));
  const actions = make('div', 'detail-actions');
  const cancel = make('button', 'button secondary', 'Keep Receipt'); cancel.type = 'button';
  cancel.addEventListener('click', () => { detailDialog.close(); openDetail(p.id); });
  const confirmDelete = make('button', 'button danger', 'Delete Receipt'); confirmDelete.type = 'button';
  confirmDelete.addEventListener('click', async () => {
    if (!await persist(purchases.filter(item => item.id !== p.id))) return;
    detailDialog.close(); render(); showNotice('Receipt deleted. Dashboard totals updated.');
  });
  actions.append(cancel, confirmDelete); host.append(body, actions);
}

function exportData() {
  const blob = new Blob([JSON.stringify(purchases, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob); const link = document.createElement('a');
  link.href = url; link.download = 'purchasepilot-receipts.json'; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

document.querySelectorAll('[data-close-form]').forEach(button => button.addEventListener('click', closeForm));
setupReceiptLibrary({
  openPurchase: openDetail,
  linkedPurchase: imageId => purchases.find(purchase => purchase.receiptImageId === imageId),
  useReceipt: (image, fields) => openForm(null, image, fields),
  enterManually: () => openForm(),
});
$('receipt-form').addEventListener('submit', saveForm);
$('export-data').addEventListener('click', exportData);
$('purchase-search').addEventListener('input', renderTable);
$('category-filter').addEventListener('change', renderTable);
document.addEventListener('click', event => {
  const button = event.target.closest('[data-open]');
  if (button) openDetail(button.dataset.open, button.hasAttribute('data-show-receipt'));
});
window.addEventListener('hashchange', () => {
  setView(location.hash.slice(1));
  if (currentView === 'policies') void policies.refresh();
});
receiptDialog.addEventListener('close', () => { editingId = null; });
receiptDialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
await Promise.all([load(), policies.refresh()]);
render(); setView(location.hash.slice(1));

