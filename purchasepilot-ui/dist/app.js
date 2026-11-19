import { STORAGE_KEY, CATEGORIES, today, daysUntil, money, dateLabel, centsFromInput, validatePurchase, isRecord } from './model.js';

const $ = id => document.getElementById(id);
const form = $('receipt-form');
const receiptDialog = $('receipt-dialog');
const detailDialog = $('detail-dialog');
let purchases = [];
let editingId = null;
let currentView = 'overview';
let noticeTimer;

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const data = JSON.parse(raw);
    if (!Array.isArray(data)) throw new Error('Invalid saved data');
    return data.filter(isRecord);
  } catch {
    showNotice('Saved receipts could not be read. New entries will replace the unreadable data.', true, false);
    return [];
  }
}

function persist(next) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    purchases = next;
    return true;
  } catch {
    showNotice('This browser could not save your receipt. Check available storage and try again.', true);
    return false;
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
  $('returns-count').textContent = countLabel(purchases.filter(p => p.returnBy && daysUntil(p.returnBy) >= 0 && daysUntil(p.returnBy) <= 7).length);
  $('warranties-count').textContent = countLabel(purchases.filter(p => p.warrantyEnd && daysUntil(p.warrantyEnd) >= 0).length);
}

function visiblePurchases() {
  let result = [...purchases].sort(purchaseSort);
  if (currentView === 'returns') result = result.filter(p => p.returnBy && daysUntil(p.returnBy) >= 0);
  if (currentView === 'warranties') result = result.filter(p => p.warrantyEnd && daysUntil(p.warrantyEnd) >= 0);
  const query = $('purchase-search').value.trim().toLowerCase();
  const category = $('category-filter').value;
  if (query) result = result.filter(p => `${p.item} ${p.store}`.toLowerCase().includes(query));
  if (category) result = result.filter(p => p.category === category);
  if (currentView === 'overview') result = result.slice(0, 5);
  return result;
}

function renderTable() {
  const rows = $('purchase-rows');
  rows.replaceChildren();
  const visible = visiblePurchases();
  const eligible = currentView === 'returns' ? purchases.filter(p => p.returnBy && daysUntil(p.returnBy) >= 0).length : currentView === 'warranties' ? purchases.filter(p => p.warrantyEnd && daysUntil(p.warrantyEnd) >= 0).length : purchases.length;
  $('purchase-total').textContent = eligible ? `${eligible} ${eligible === 1 ? 'purchase' : 'purchases'}` : '';
  $('table-wrap').hidden = visible.length === 0;
  $('empty-purchases').hidden = purchases.length !== 0;
  $('no-matches').hidden = purchases.length === 0 || visible.length !== 0;
  $('purchase-filters').hidden = purchases.length === 0 || currentView === 'overview';
  for (const p of visible) {
    const tr = document.createElement('tr');
    const itemCell = document.createElement('td');
    const item = make('button', 'item-button');
    item.type = 'button'; item.dataset.open = p.id;
    item.append(make('span', 'item-icon', iconFor(p.category)), make('span', '', p.item));
    itemCell.append(item);
    const store = make('td', '', p.store);
    const date = make('td', '', dateLabel(p.date, true));
    const amount = make('td', 'amount', money(p.cents));
    const actionCell = make('td', 'row-action');
    const action = make('button', 'link-button', 'View');
    action.type = 'button'; action.dataset.open = p.id;
    action.setAttribute('aria-label', `View ${p.item}`);
    actionCell.append(action);
    tr.append(itemCell, store, date, amount, actionCell);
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
    const matches = purchases.filter(p => p[field] && daysUntil(p[field]) >= 0).sort((a, b) => a[field].localeCompare(b[field])).slice(0, 4);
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
  if (!['overview', 'purchases', 'returns', 'warranties', 'settings'].includes(view)) view = 'overview';
  currentView = view;
  const titles = { overview: ['Your purchases, organized.', 'Keep receipts, deadlines, and warranties in one place.'], purchases: ['Your purchases', 'Browse and manage your saved receipts.'], returns: ['Returns', 'Keep track of your upcoming return deadlines.'], warranties: ['Warranties', 'See the warranties you have saved.'], settings: ['Settings', 'How your receipt data is stored.'] };
  $('page-title').textContent = titles[view][0]; $('page-subtitle').textContent = titles[view][1];
  $('purchases-title').textContent = view === 'returns' ? 'Purchases with return dates' : view === 'warranties' ? 'Purchases under warranty' : view === 'purchases' ? 'All purchases' : 'Recent purchases';
  $('settings-panel').hidden = view !== 'settings';
  document.querySelector('.stats').hidden = view === 'settings';
  document.querySelector('.content-grid').hidden = view === 'settings';
  for (const link of document.querySelectorAll('[data-view]')) { const active = link.dataset.view === view; link.classList.toggle('active', active); if (active) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current'); }
  renderTable();
}

function openForm(p = null) {
  editingId = p?.id || null;
  form.reset(); $('form-error').hidden = true;
  form.elements.date.value = p?.date || today();
  form.elements.date.max = today();
  if (p) for (const field of ['store', 'item', 'category', 'payment', 'returnBy', 'warrantyEnd', 'notes']) form.elements.namedItem(field).value = p[field] || '';
  form.elements.amount.value = p ? (p.cents / 100).toFixed(2) : '';
  $('dialog-title').textContent = p ? 'Edit Receipt' : 'Add Receipt';
  $('save-button').textContent = p ? 'Save Changes' : 'Save Receipt';
  receiptDialog.showModal();
  form.elements.store.focus();
}

function closeForm() { receiptDialog.close(); editingId = null; }

function formData() {
  const data = Object.fromEntries(new FormData(form).entries());
  for (const field of ['store', 'item', 'payment', 'notes']) data[field] = (data[field] || '').trim();
  return data;
}

function saveForm(event) {
  event.preventDefault();
  const data = formData();
  const error = validatePurchase(data);
  if (error) { $('form-error').textContent = error; $('form-error').hidden = false; const missing = [...form.querySelectorAll('[required]')].find(input => !input.value.trim()); if (missing) missing.focus(); return; }
  const record = { id: editingId || (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`), store: data.store, item: data.item, date: data.date, cents: centsFromInput(data.amount), category: data.category, payment: data.payment, returnBy: data.returnBy, warrantyEnd: data.warrantyEnd, notes: data.notes, returned: false };
  const next = editingId ? purchases.map(p => p.id === editingId ? record : p) : [record, ...purchases];
  if (!persist(next)) { $('form-error').textContent = 'Could not save this receipt. Please try again.'; $('form-error').hidden = false; return; }
  const wasEditing = !!editingId;
  closeForm(); detailDialog.close(); render();
  showNotice(wasEditing ? 'Receipt updated successfully.' : 'Receipt added successfully.');
}

function detailField(label, value, full = false) {
  const field = make('div', `detail-field${full ? ' full' : ''}`);
  field.append(make('small', '', label), make('strong', '', value || '—'));
  return field;
}

function openDetail(id) {
  const p = purchases.find(item => item.id === id); if (!p) return;
  const host = $('detail-content'); host.replaceChildren();
  const body = make('div', 'detail-body');
  const title = make('h2', '', p.item); title.id = 'detail-title';
  const fields = make('div', 'detail-grid');
  fields.append(detailField('Total', money(p.cents)), detailField('Purchase date', dateLabel(p.date, true)), detailField('Category', p.category), detailField('Payment method', p.payment), detailField('Return deadline', p.returnBy ? dateLabel(p.returnBy, true) : ''), detailField('Warranty expiration', p.warrantyEnd ? dateLabel(p.warrantyEnd, true) : ''), detailField('Notes', p.notes, true));
  body.append(title, make('p', 'detail-store', p.store), fields);
  const actions = make('div', 'detail-actions');
  const close = make('button', 'button secondary', 'Close'); close.type = 'button'; close.addEventListener('click', () => detailDialog.close());
  const edit = make('button', 'button primary', 'Edit'); edit.type = 'button'; edit.addEventListener('click', () => { detailDialog.close(); openForm(p); });
  const remove = make('button', 'button danger', 'Delete'); remove.type = 'button'; remove.addEventListener('click', () => deletePurchase(p));
  actions.append(close, edit, remove); host.append(body, actions); detailDialog.showModal();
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
  confirmDelete.addEventListener('click', () => {
    if (!persist(purchases.filter(item => item.id !== p.id))) return;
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
$('add-receipt').addEventListener('click', () => openForm());
$('empty-add').addEventListener('click', () => openForm());
$('receipt-form').addEventListener('submit', saveForm);
$('export-data').addEventListener('click', exportData);
$('purchase-search').addEventListener('input', renderTable);
$('category-filter').addEventListener('change', renderTable);
document.addEventListener('click', event => { const id = event.target.closest('[data-open]')?.dataset.open; if (id) openDetail(id); });
window.addEventListener('hashchange', () => setView(location.hash.slice(1)));
receiptDialog.addEventListener('close', () => { editingId = null; });
purchases = load(); render(); setView(location.hash.slice(1));

