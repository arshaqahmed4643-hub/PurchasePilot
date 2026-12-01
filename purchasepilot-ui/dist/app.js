import { STORAGE_KEY, CATEGORIES, CATEGORY_COLORS, today, localDate, daysUntil, money, dateLabel, centsFromInput, validatePurchase, isRecord } from './model.js';
import { receiptImageUrl, setupReceiptLibrary } from './receipt-library.js';
import { setupPolicyDocuments } from './policy-documents.js';
import { setupCoverage } from './coverage.js';
import { downloadSensitive, fetchAccountData, loadAccount, requireSensitiveAccess } from './account-session.js';
import { setupAccountMfa } from './account-mfa.js';
import { setupBudgets } from './budgets.js';

const $ = id => document.getElementById(id);
const setMfaEnabled = setupAccountMfa();
const form = $('receipt-form');
const receiptDialog = $('receipt-dialog');
const detailDialog = $('detail-dialog');
const policies = setupPolicyDocuments(make);
let purchases = [];
const budgets = setupBudgets(() => purchases);
const coverage = setupCoverage({ make, getPurchases: () => purchases, onChange: render, openPurchase: openDetail });
let editingId = null;
let receiptImageId;
let receiptEmailId;
let receiptUploadUrl;
let editingHistory = false;
const selectedHistory = new Set();
let receiptUploadedAt;
let currentView = 'overview';
let viewMotion;
let noticeTimer;
let purchaseVersion;
let saving = false;
const returnStatuses = {
  open: 'Not returned',
  pending: 'Returned · Refund pending',
  received: 'Returned · Refund received',
};

async function load(importLegacy) {
  try {
    const response = await fetchAccountData('/api/purchases');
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
  if (!importLegacy) return;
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

async function persist(next, privateEditId) {
  if (!purchaseVersion || saving) return false;
  saving = true;
  try {
    const existingIds = new Set(purchases.map(purchase => purchase.id));
    const payload = next.map(({ payment, notes, ...purchase }) =>
      purchase.id === privateEditId || !existingIds.has(purchase.id) ? { ...purchase, payment, notes } : purchase);
    const response = await fetchAccountData('/api/purchases', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'If-Match': purchaseVersion },
      body: JSON.stringify(payload),
    });
    if (response.status === 412) {
      showNotice('Purchases changed in another window. Reopen PurchasePilot before saving again.', true, false);
      return false;
    }
    if (!response.ok) throw new Error('Could not save purchases');
    purchaseVersion = response.headers.get('ETag');
    purchases = await response.json();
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
function iconFor(category) { return ({ Electronics: '▣', Clothing: '◈', Home: '⌂', Groceries: '♧', Food: '🍴', Health: '✚', Other: '▤' })[category] || '▤'; }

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
  const currentDay = today();
  const activePlans = coverage.list().filter(plan => plan.ends >= currentDay && (!plan.starts || plan.starts <= currentDay));
  $('warranties-count').textContent = countLabel(purchases.filter(p => p.warrantyEnd >= currentDay).length + activePlans.length);
}

function eligiblePurchases() {
  if (currentView === 'purchases') {
    const sort = $('purchase-sort').value;
    if (sort === 'purchased-newest') return [...purchases].sort(purchaseSort);
    if (sort === 'total-highest') return [...purchases].sort((a, b) => b.cents - a.cents || purchaseSort(a, b));
    if (sort === 'total-lowest') return [...purchases].sort((a, b) => a.cents - b.cents || purchaseSort(a, b));
    const direction = sort === 'added-oldest' ? 1 : -1;
    return [...purchases].sort((a, b) => {
      if (a.addedAt && b.addedAt) {
        return direction * a.addedAt.localeCompare(b.addedAt) || purchaseSort(a, b);
      }
      return Number(Boolean(b.addedAt)) - Number(Boolean(a.addedAt)) || purchaseSort(a, b);
    });
  }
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
  const period = $('purchase-period').value;
  const dateFilter = isPurchases && period ? $(`purchase-added-${period}`).value : '';
  const photoFilter = isPurchases ? $('purchase-photo-filter').value : '';
  const visible = currentView === 'overview' ? eligible.slice(0, 5) : eligible.filter(p =>
    (!query || `${p.item} ${p.store}`.toLowerCase().includes(query)) &&
    (!category || p.category === category) &&
    (!dateFilter || (p.addedAt && localDate(new Date(p.addedAt)).slice(0, { day: 10, month: 7, year: 4 }[period]) === dateFilter)) &&
    (!photoFilter || Boolean(p.receiptImageId) === (photoFilter === 'with')));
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
  $('purchase-history-filters').hidden = !isPurchases;
  $('edit-history').hidden = !isPurchases;
  $('edit-history').disabled = purchases.length === 0;
  if (!isPurchases || !purchases.length) editingHistory = false;
  const visibleIds = new Set(visible.map(p => p.id));
  for (const id of selectedHistory) {
    if (!editingHistory || !visibleIds.has(id)) selectedHistory.delete(id);
  }
  $('edit-history').textContent = editingHistory ? 'Done' : 'Edit';
  $('edit-history').setAttribute('aria-expanded', String(editingHistory));
  $('history-bulk').hidden = $('history-check-heading').hidden = !editingHistory;
  function updateSelection() {
    $('select-history').disabled = !visible.length;
    $('select-history').checked = visible.length > 0 && selectedHistory.size === visible.length;
    $('select-history').indeterminate = selectedHistory.size > 0 && selectedHistory.size < visible.length;
    $('delete-selected').disabled = !selectedHistory.size;
    $('delete-selected').textContent = selectedHistory.size ? `Delete selected (${selectedHistory.size})` : 'Delete selected';
  }
  updateSelection();
  $('select-history').onchange = () => {
    selectedHistory.clear();
    if ($('select-history').checked) visible.forEach(p => selectedHistory.add(p.id));
    renderTable();
  };
  $('purchase-date-heading').textContent = isReturns ? 'Return deadline' : isWarranties ? 'Warranty expiration' : 'Purchased';
  const overview = currentView === 'overview';
  $('purchase-store-heading').hidden = overview;
  $('purchase-category-heading').hidden = !isPurchases;
  $('purchase-added-heading').hidden = !isPurchases;
  const statusHeading = $('purchase-status-heading');
  statusHeading.hidden = !isTrackingView;
  statusHeading.textContent = isReturns ? 'Return status' : 'Warranty status';
  for (const p of visible) {
    const tr = document.createElement('tr');
    const itemCell = document.createElement('td');
    const item = make('button', 'item-button');
    item.type = 'button'; item.dataset.open = p.id;
    const label = overview ? p.category + ' purchase' : p.item;
    const thumbnail = make('span', 'item-icon', iconFor(p.category));
    thumbnail.style.setProperty('--category-color', CATEGORY_COLORS[p.category]);
    thumbnail.setAttribute('aria-hidden', 'true');
    item.append(thumbnail, make('span', '', label));
    itemCell.append(item);
    const store = make('td', '', overview ? '' : p.store);
    store.hidden = overview;
    const date = make('td', '', dateLabel(isReturns ? p.returnBy : isWarranties ? p.warrantyEnd : p.date, true));
    if (isReturns && p.returnBy && !p.returned) {
      date.append(make('small', 'return-timing', deadlineTiming(p.returnBy)));
    }
    const amount = make('td', 'amount', money(p.cents));
    const actionCell = make('td', isPurchases || isWarranties ? 'row-action purchase-row-actions' : 'row-action');
    const action = make('button', 'link-button', isReturns ? 'Manage' : 'View');
    action.type = 'button'; action.dataset.open = p.id;
    action.setAttribute('aria-label', `${action.textContent} ${label}`);
    actionCell.append(action);
    if (isPurchases) {
      const edit = make('button', 'link-button', 'Edit');
      edit.type = 'button';
      edit.setAttribute('aria-label', `Edit ${p.item}`);
      edit.addEventListener('click', () => { if (!saving) openForm(p); });
      const remove = make('button', 'link-button delete-purchase', 'Delete');
      remove.type = 'button';
      remove.setAttribute('aria-label', `Delete ${p.item}`);
      remove.addEventListener('click', () => { if (!saving) deletePurchase(p); });
      actionCell.append(edit, remove);
    }
    if (isWarranties && p.receiptImageId) {
      const receipt = make('button', 'link-button', 'View receipt');
      receipt.type = 'button';
      receipt.dataset.open = p.id;
      receipt.dataset.showReceipt = '';
      receipt.setAttribute('aria-label', `View receipt photo for ${p.item}`);
      actionCell.append(receipt);
    }
    tr.append(itemCell, store, date, amount, actionCell);
    if (editingHistory) {
      const check = make('input');
      check.type = 'checkbox';
      check.checked = selectedHistory.has(p.id);
      check.setAttribute('aria-label', `Select ${p.item}`);
      check.onchange = () => {
        if (check.checked) selectedHistory.add(p.id);
        else selectedHistory.delete(p.id);
        updateSelection();
      };
      const cell = make('td');
      cell.append(check);
      tr.prepend(cell);
    }
    if (isPurchases) {
      tr.insertBefore(make('td', '', p.category), date);
      const added = p.addedAt ? dateLabel(localDate(new Date(p.addedAt)), true) : 'Unknown';
      tr.insertBefore(make('td', '', added), amount);
    }
    if (isReturns) tr.insertBefore(make('td', '', returnStatuses[returnStatus(p)]), actionCell);
    if (isWarranties) {
      const days = daysUntil(p.warrantyEnd);
      const status = days < 0 ? 'Expired' : days === 0 ? 'Expires today' : 'Active';
      tr.insertBefore(make('td', '', status), actionCell);
    }
    rows.append(tr);
  }
}

const shareLabel = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });

function renderCategories() {
  const host = $('category-summary'); host.replaceChildren();
  if (!purchases.length) { host.append(make('p', 'muted-text', 'Your category totals will appear when you add a receipt.')); return; }
  const totals = new Map(CATEGORIES.map(category => [category, 0]));
  purchases.forEach(p => totals.set(p.category, totals.get(p.category) + p.cents));
  const entries = [...totals].filter(([, cents]) => cents > 0).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((sum, [, cents]) => sum + cents, 0);
  const chart = make('div', 'spending-pie');
  const center = make('div', 'spending-pie-center');
  center.append(make('span', '', 'All-time spending'), make('strong', '', money(total)));
  chart.append(center);
  const layout = make('div', 'spending-breakdown');
  const legend = make('ul', 'spending-legend');
  const stops = [];
  let used = 0;
  for (const [category, cents] of entries) {
    const color = CATEGORY_COLORS[category];
    const start = used / total * 100;
    used += cents;
    const end = used / total * 100;
    stops.push(`${color} ${start}% ${end}%`);
    const row = make('li', 'spending-legend-row');
    const swatch = make('span', 'spending-swatch');
    swatch.style.backgroundColor = color;
    swatch.setAttribute('aria-hidden', 'true');
    const fraction = cents / total;
    row.append(swatch, make('span', '', category), make('span', 'spending-share',
      fraction < 0.001 ? '<0.1%' : shareLabel.format(fraction)), make('strong', '', money(cents)));
    legend.append(row);
  }
  const background = stops.length === 1 ? CATEGORY_COLORS[entries[0][0]] : `conic-gradient(${stops.join(', ')})`;
  chart.style.setProperty('--spending-slices', background);
  layout.append(chart, legend);
  host.append(layout);
}

function renderReminders() {
  for (const [hostId, field, empty] of [['return-list', 'returnBy', 'No upcoming return deadlines.'], ['warranty-list', 'warrantyEnd', 'No active warranty dates saved.']]) {
    const host = $(hostId); host.replaceChildren();
    const matches = purchases.filter(p => p[field] && daysUntil(p[field]) >= 0 && (field !== 'returnBy' || !p.returned))
      .map(p => ({ label: p.category + ' purchase', date: p[field], icon: iconFor(p.category), open: () => openDetail(p.id) }));
    if (field === 'warrantyEnd') {
      for (const plan of coverage.list().filter(plan => plan.ends && daysUntil(plan.ends) >= 0)) {
        matches.push({ label: 'Protection plan', date: plan.ends, icon: '♢', open: () => coverage.openById(plan.id) });
      }
    }
    matches.sort((a, b) => a.date.localeCompare(b.date));
    if (!matches.length) { host.append(make('p', 'muted-text', empty)); continue; }
    for (const item of matches.slice(0, 4)) {
      const button = make('button', 'reminder'); button.type = 'button'; button.addEventListener('click', item.open);
      const copy = make('span', 'reminder-copy');
      const date = make('small', '', dateLabel(item.date, true));
      const days = daysUntil(item.date);
      date.append(make('span', 'due', days === 0 ? 'Today' : `${days} ${days === 1 ? 'day' : 'days'} left`));
      copy.append(make('strong', '', item.label), date);
      button.append(make('span', 'reminder-icon', item.icon), copy);
      host.append(button);
    }
  }
}

function renderSpendingTrend() {
  const host = $('spending-trend');
  const now = new Date();
  const monthLabel = new Intl.DateTimeFormat('en-US', { month: 'short' });
  const fullMonthLabel = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' });
  const compactAmount = new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1,
  });
  const months = Array.from({ length: 6 }, (_, index) => new Date(now.getFullYear(), now.getMonth() - 5 + index, 1));
  const totals = new Map(months.map(month => [localDate(month).slice(0, 7), 0]));
  for (const purchase of purchases) {
    const month = purchase.date.slice(0, 7);
    if (totals.has(month)) totals.set(month, totals.get(month) + purchase.cents);
  }

  const peak = Math.max(...totals.values(), 1);
  const bars = make('ol', 'trend-bars');
  months.forEach((month, index) => {
    const cents = totals.get(localDate(month).slice(0, 7));
    const item = make('li', index === months.length - 1 ? 'trend-month trend-current' : 'trend-month');
    const visual = make('div', 'trend-column');
    visual.setAttribute('aria-hidden', 'true');
    const bar = make('div', 'trend-bar');
    bar.style.setProperty('--trend-height', `${cents / peak * 100}%`);
    bar.hidden = !cents;
    visual.append(bar);
    const label = make('span', 'trend-label', monthLabel.format(month));
    const amount = make('strong', 'trend-amount', cents >= 100000 ? compactAmount.format(cents / 100) : money(cents));
    amount.title = money(cents);
    label.setAttribute('aria-hidden', 'true');
    amount.setAttribute('aria-hidden', 'true');
    item.append(make('span', 'sr-only', fullMonthLabel.format(month) + ', ' + money(cents)), visual, label, amount);
    bars.append(item);
  });
  host.replaceChildren(bars);
}

function renderAttention() {
  const host = $('attention-list');
  host.replaceChildren();
  if (!purchaseVersion) {
    host.append(make('p', 'muted-text', 'Follow-up items could not be checked because purchases are unavailable.'));
    return;
  }
  const receiptIds = new Set(purchases.flatMap(item => [item.receiptImageId, item.receiptEmailId]).filter(Boolean));
  const purchaseIds = new Set(purchases.map(item => item.id));
  const receipts = receiptLibrary.list();
  const groups = [
    { title: 'Receipts to review', reason: 'These files have no saved purchase. Review the details and save the purchase to clear the reminder.', action: 'Review', items: (receipts || []).filter(item => !receiptIds.has(item.id))
      .map(item => ({ label: 'Saved receipt', open: () => receiptLibrary.openReceipt(item.id) })) },
    { title: 'Unlinked coverage', action: 'Link', items: coverage.list().filter(item => !purchaseIds.has(item.purchaseId))
      .map(item => ({ label: 'Protection plan', open: () => coverage.openById(item.id) })) },
    { title: 'Pending refunds', action: 'View', items: purchases.filter(item => returnStatus(item) === 'pending').sort(purchaseSort)
      .map(item => ({ label: item.category + ' purchase', open: () => openDetail(item.id) })) },
  ].filter(group => group.items.length);

  if (!receipts) host.append(make('p', 'muted-text', 'Receipt status is unavailable. Open Receipt Library to try again.'));
  if (!coverage.isLoaded()) host.append(make('p', 'muted-text', 'Coverage status is unavailable.'));
  if (!groups.length) {
    if (receipts && coverage.isLoaded()) host.append(make('p', 'muted-text', 'You’re all caught up.'));
    return;
  }
  for (const group of groups) {
    const section = make('section', 'attention-group');
    const heading = make('h3', '', `${group.title} (${group.items.length})`);
    const list = make('ul', 'attention-items');
    for (const item of group.items) {
      const row = make('li');
      const button = make('button', 'attention-action');
      button.type = 'button';
      button.addEventListener('click', item.open);
      button.append(make('span', '', item.label), make('strong', '', group.action));
      row.append(button);
      list.append(row);
    }
    section.append(heading);
    if (group.reason) section.append(make('p', 'attention-reason', group.reason));
    section.append(list);
    host.append(section);
  }
}

function render() {
  budgets.render();
  renderStats(); renderTable(); renderCategories(); renderSpendingTrend(); renderReminders(); renderAttention(); coverage.render();
}

function addOverviewHelp() {
  const sections = [
    ['#returns-title', 'The next four return deadlines for purchases you haven’t marked as returned. Select a purchase to update its status.'],
    ['#warranty-title', 'The next four saved expiration dates for purchase warranties and imported protection plans. Select a reminder to see the details.'],
    ['#attention-title', 'A receipt can have a scanned amount and still have no linked purchase. Review opens its details so you can save the purchase. If it is already in your history, check for a duplicate before saving. This panel also lists unlinked protection plans and pending refunds.'],
  ];
  for (const [selector, explanation] of sections) {
    const title = document.querySelector(selector);
    const group = make('span', 'overview-help-heading');
    const button = make('button', 'overview-help-button', 'i');
    const info = make('div', 'overview-help-popover', explanation);
    const topic = title.textContent;
    info.id = (title.id || topic.toLowerCase().replaceAll(' ', '-')) + '-help';
    info.popover = 'auto';
    info.setAttribute('aria-label', topic);
    button.type = 'button';
    button.title = 'More info';
    button.setAttribute('aria-label', 'More info about ' + topic);
    button.popoverTargetElement = info;
    title.before(group);
    group.append(title, button);
    document.body.append(info);
    info.addEventListener('toggle', event => {
      if (event.newState !== 'open') return;
      const anchor = button.getBoundingClientRect();
      const box = info.getBoundingClientRect();
      info.style.left = Math.max(8, Math.min(anchor.left, document.documentElement.clientWidth - box.width - 8)) + 'px';
      info.style.top = (anchor.bottom + box.height + 12 <= innerHeight ? anchor.bottom + 6 : Math.max(8, anchor.top - box.height - 6)) + 'px';
    });
  }
}
addOverviewHelp();

function setView(view) {
  if (!['overview', 'purchases', 'returns', 'warranties', 'policies', 'budgets', 'settings'].includes(view)) view = 'overview';
  const changed = currentView !== view;
  currentView = view;
  if (view !== 'overview') document.querySelector('.overview-help-popover:popover-open')?.hidePopover();
  document.documentElement.dataset.section = view;
  const isPurchaseList = ['purchases', 'returns', 'warranties'].includes(view);
  const titles = { budgets: ['Budgets', 'Set overall and category spending limits for each period.'], overview: ['Your purchases, organized.', 'Keep receipts, deadlines, and warranties in one place.'], purchases: ['Purchases', 'Find purchases and manage their receipts.'], returns: ['Returns', 'Track return deadlines and refunds.'], warranties: ['Warranties', 'Check expiration dates and find your original receipts.'], policies: ['Policy Documents', 'Save return policies, warranties, and card benefit guides as PDFs.'], settings: ['Settings', 'How your receipt data is stored.'] };
  $('page-title').textContent = titles[view][0]; $('page-subtitle').textContent = titles[view][1];
  $('purchases-title').textContent = view === 'returns' ? 'Tracked returns' : view === 'warranties' ? 'Tracked warranties' : view === 'purchases' ? 'Purchase history' : 'Recent purchases';
  $('settings-panel').hidden = view !== 'settings';
  $('policy-panel').hidden = view !== 'policies';
  $('coverage-panel').hidden = view !== 'warranties';
  $('budget-manager').hidden = view !== 'budgets';
  const hidePurchases = view === 'budgets' || view === 'settings' || view === 'policies';
  document.querySelector('.heading-actions').hidden = hidePurchases;
  document.querySelector('.stats').hidden = hidePurchases || isPurchaseList;
  document.querySelector('.content-grid').hidden = hidePurchases;
  document.querySelector('.content-grid').classList.toggle('purchase-list-view', isPurchaseList);
  document.querySelector('.category-panel').hidden = isPurchaseList;
  $('spending-trend-panel').hidden = view !== 'overview';
  $('budget-panel').hidden = view !== 'overview';
  if (view === 'overview') budgets.render();
  document.querySelector('.right-column').hidden = isPurchaseList;
  const filters = $('purchase-filters');
  if (view === 'purchases') $('table-wrap').before(filters);
  else $('no-matches').after(filters);
  for (const link of document.querySelectorAll('[data-view]')) { const active = link.dataset.view === view; link.classList.toggle('active', active); if (active) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current'); }
  renderTable();
  if (changed) {
    viewMotion?.cancel();
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      viewMotion = $('main').animate([{ opacity: 0.92, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }],
        { duration: 180, easing: 'ease-out' });
    }
  }
}

async function privatePurchase(purchase) {
  if (!await requireSensitiveAccess()) return null;
  try {
    const response = await fetchAccountData('/api/purchases/private/' + encodeURIComponent(purchase.id));
    if (!response.ok) throw new Error('Could not load private purchase details.');
    return { ...purchase, ...await response.json() };
  } catch (error) {
    showNotice(error.message, true);
    return null;
  }
}

async function openForm(p = null, image = null, fields = null) {
  if (p) {
    p = await privatePurchase(p);
    if (!p) return;
  }
  editingId = p?.id || null;
  const email = image?.type === 'message/rfc822';
  receiptImageId = p?.receiptImageId || (!email && image?.id);
  receiptEmailId = p?.receiptEmailId || (email && image.id);
  receiptUploadedAt = image?.createdAt;
  form.reset(); $('form-error').hidden = true;
  form.elements.countTowardsBudget.checked = p?.countTowardsBudget !== false;
  policies.renderEditor(p);
  form.elements.date.value = p?.date || fields?.date || (image ? '' : today());
  form.elements.date.max = today();
  if (p) for (const field of ['store', 'item', 'category', 'payment', 'returnBy', 'warrantyEnd', 'notes']) form.elements.namedItem(field).value = p[field] || '';
  form.elements.amount.value = p ? (p.cents / 100).toFixed(2) : fields?.amount || '';
  if (fields?.store) form.elements.store.value = fields.store;
  if (fields) form.elements.namedItem('item').value = fields.store ? `Receipt from ${fields.store}` : 'Scanned receipt';
  if (email && fields) {
    if (fields.item) form.elements.namedItem('item').value = fields.item;
    form.elements.notes.value = fields.notes || '';
    form.elements.warrantyEnd.value = fields.warrantyEnd || '';
  }
  if (CATEGORIES.includes(fields?.category)) form.elements.category.value = fields.category;
  if (fields?.returnBy) form.elements.returnBy.value = fields.returnBy;
  $('receipt-form-options').open = !fields || Boolean(fields.returnBy || (email && (fields.notes || fields.warrantyEnd)));
  $('receipt-form-guidance').textContent = fields ?
    'Compare the suggested fields with the original. Save the purchase to clear its review reminder.' :
    image ? 'Enter the purchase details and save to clear this receipt’s review reminder.' : 'Enter the details from your purchase.';
  const photoDetails = $('receipt-form-photo');
  const photo = $('receipt-form-photo-image');
  photoDetails.hidden = !receiptImageId && !receiptEmailId;
  photoDetails.open = Boolean(fields && !photoDetails.hidden);
  photoDetails.querySelector('summary').textContent = receiptEmailId ? 'Original email' : 'Original receipt';
  photo.hidden = !receiptImageId;
  $('email-preview').textContent = fields?.preview || '';
  $('email-preview').hidden = !fields?.preview;
  $('email-download').hidden = !receiptEmailId;
  if (receiptUploadUrl) URL.revokeObjectURL(receiptUploadUrl);
  receiptUploadUrl = image?.localFile ? URL.createObjectURL(image.localFile) : undefined;
  if (receiptEmailId) $('email-download').href = receiptUploadUrl || receiptImageUrl(receiptEmailId);
  else $('email-download').removeAttribute('href');
  receiptDialog.classList.toggle('receipt-review', photoDetails.open);
  if (receiptImageId) photo.src = receiptUploadUrl || receiptImageUrl(receiptImageId);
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
  record.countTowardsBudget = form.elements.countTowardsBudget.checked;
  if (!editingId) record.addedAt = receiptUploadedAt || new Date().toISOString();
  if (receiptEmailId) record.receiptEmailId = receiptEmailId;
  const policyDocumentIds = policies.selectedIds(previous?.policyDocumentIds);
  if (policyDocumentIds.length) record.policyDocumentIds = policyDocumentIds;
  else delete record.policyDocumentIds;
  const next = editingId ? purchases.map(p => p.id === editingId ? record : p) : [record, ...purchases];
  const wasEditing = !!editingId;
  if (!await persist(next, record.id)) {
    const notice = $('notice');
    $('form-error').textContent = !notice.hidden && notice.classList.contains('error') ?
      notice.textContent : 'Could not save this receipt. Please try again.';
    $('form-error').hidden = false;
    return;
  }
  closeForm(); detailDialog.close(); render();
  void receiptLibrary.refresh().catch(() => {});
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

async function openDetail(id, showReceipt = false) {
  const purchase = purchases.find(item => item.id === id);
  if (!purchase) return;
  const p = await privatePurchase(purchase);
  if (!p || detailDialog.open) return;
  const host = $('detail-content'); host.replaceChildren();
  const body = make('div', 'detail-body');
  const title = make('h2', '', p.item); title.id = 'detail-title';
  const fields = make('div', 'detail-grid');
  fields.append(detailField('Total', money(p.cents)), detailField('Purchase date', dateLabel(p.date, true)), detailField('Category', p.category), detailField('Payment method', p.payment), detailField('Return deadline', p.returnBy ? dateLabel(p.returnBy, true) : ''), detailField('Warranty expiration', p.warrantyEnd ? dateLabel(p.warrantyEnd, true) : ''), detailField('Notes', p.notes, true));
  body.append(title, make('p', 'detail-store', p.store), fields, returnStatusForm(p));
  if (p.receiptEmailId) {
    const original = make('a', 'button secondary', 'Download original email');
    original.href = receiptImageUrl(p.receiptEmailId);
    original.download = 'confirmation.eml';
    original.addEventListener('click', downloadSensitive);
    body.append(original);
  }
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
  const fromDetails = detailDialog.open;
  const host = $('detail-content'); host.replaceChildren();
  const body = make('div', 'detail-body');
  const title = make('h2', '', 'Delete purchase?'); title.id = 'detail-title';
  const message = `Remove “${p.item}” from your purchase history? This cannot be undone.`;
  body.append(title, make('p', 'detail-store', p.receiptImageId || p.receiptEmailId
    ? `${message} Its receipt will also be deleted unless another purchase uses it.` : message));
  const error = make('p', 'form-error');
  error.setAttribute('role', 'alert');
  error.hidden = true;
  body.append(error);
  const actions = make('div', 'detail-actions');
  const cancel = make('button', 'button secondary', 'Keep Purchase'); cancel.type = 'button';
  cancel.addEventListener('click', () => {
    detailDialog.close();
    if (fromDetails) openDetail(p.id);
  });
  const confirmDelete = make('button', 'button danger', 'Delete Purchase'); confirmDelete.type = 'button';
  confirmDelete.addEventListener('click', async () => {
    cancel.disabled = confirmDelete.disabled = true;
    error.hidden = true;
    if (!await requireSensitiveAccess('library')) {
      cancel.disabled = confirmDelete.disabled = false;
      return;
    }
    if (!await persist(purchases.filter(item => item.id !== p.id))) {
      error.textContent = $('notice').classList.contains('error') ?
        $('notice').textContent : 'Could not delete this purchase. Please try again.';
      error.hidden = false;
      cancel.disabled = confirmDelete.disabled = false;
      return;
    }
    detailDialog.close(); render(); showNotice('Purchase deleted. Dashboard totals updated.');
    void receiptLibrary.refresh().catch(() => {});
  });
  actions.append(cancel, confirmDelete); host.append(body, actions);
  if (!fromDetails) detailDialog.showModal();
  cancel.focus();
}

function updatePurchasePeriod() {
  const period = $('purchase-period').value;
  for (const option of ['day', 'month', 'year']) {
    $(`purchase-added-${option}`).hidden = option !== period;
  }
  renderTable();
}

async function exportData() {
  if (!await requireSensitiveAccess()) return;
  const link = document.createElement('a');
  link.href = '/api/purchases/export';
  link.download = 'purchasepilot-receipts.json';
  link.click();
}

document.querySelectorAll('[data-close-form]').forEach(button => button.addEventListener('click', closeForm));
const receiptLibrary = setupReceiptLibrary({
  openPurchase: openDetail,
  linkedPurchase: id => purchases.find(purchase => purchase.receiptImageId === id || purchase.receiptEmailId === id),
  useReceipt: (image, fields) => openForm(null, image, fields),
  enterManually: () => openForm(),
  onEntriesChange: renderAttention,
});
$('receipt-form').addEventListener('submit', saveForm);
$('edit-history').addEventListener('click', () => {
  editingHistory = !editingHistory;
  renderTable();
});
$('delete-selected').addEventListener('click', () => {
  $('bulk-message').textContent = `Delete ${selectedHistory.size} selected purchase(s) and their receipts? Receipts shared with other purchases will be kept.`;
  $('history-editor').showModal();
});
$('history-picker').addEventListener('submit', async event => {
  event.preventDefault();
  if (saving || !selectedHistory.size) return;
  $('confirm-bulk').disabled = $('cancel-history-edit').disabled = true;
  if (!await requireSensitiveAccess('library')) {
    $('confirm-bulk').disabled = $('cancel-history-edit').disabled = false;
    return;
  }
  const saved = await persist(purchases.filter(p => !selectedHistory.has(p.id)));
  $('confirm-bulk').disabled = $('cancel-history-edit').disabled = false;
  if (!saved) {
    $('bulk-message').textContent = $('notice').textContent || 'Could not delete purchases. Please try again.';
    return;
  }
  $('history-editor').close();
  editingHistory = false;
  render();
  void receiptLibrary.loadEntries().catch(() => {});
});
$('history-editor').addEventListener('cancel', event => { if (saving) event.preventDefault(); });
$('cancel-history-edit').addEventListener('click', () => $('history-editor').close());
$('export-data').addEventListener('click', exportData);
$('email-download').addEventListener('click', event => {
  if (!receiptUploadUrl) void downloadSensitive(event);
});
$('view-account-email').addEventListener('click', async () => {
  if (!await requireSensitiveAccess()) return;
  const status = $('account-email-status');
  try {
    const response = await fetchAccountData('/api/account/email');
    if (!response.ok) throw new Error('Could not load your sign-in email.');
    $('settings-email').value = (await response.json()).email || '';
  } catch (error) {
    status.textContent = error.message;
  }
});
$('account-email-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!await requireSensitiveAccess()) return;
  const button = $('save-account-email');
  const input = $('settings-email');
  const status = $('account-email-status');
  button.disabled = input.disabled = true;
  try {
    const response = await fetchAccountData('/api/account/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: input.value }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    input.value = result.email;
    status.textContent = 'Email saved. You can use it to sign in.';
  } catch (error) {
    status.textContent = error.message || 'Could not save your email. Please try again.';
  } finally {
    button.disabled = input.disabled = false;
  }
});
$('sign-out').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const response = await fetchAccountData('/api/account/logout', { method: 'POST' });
    if (!response.ok) throw new Error('Could not sign out');
    location.replace('/login');
  } catch {
    showNotice('Could not sign out. Please try again.', true);
    button.disabled = false;
  }
});
$('purchase-search').addEventListener('input', renderTable);
$('category-filter').addEventListener('change', renderTable);
$('purchase-sort').addEventListener('change', renderTable);
$('purchase-period').addEventListener('change', updatePurchasePeriod);
$('purchase-photo-filter').addEventListener('change', renderTable);
for (const period of ['day', 'month', 'year']) {
  $(`purchase-added-${period}`).addEventListener('input', renderTable);
}
$('reset-purchase-filters').addEventListener('click', () => {
  for (const id of ['purchase-search', 'category-filter', 'purchase-period', 'purchase-photo-filter',
    'purchase-added-day', 'purchase-added-month', 'purchase-added-year']) $(id).value = '';
  updatePurchasePeriod();
});
document.addEventListener('click', event => {
  const button = event.target.closest('[data-open]');
  if (button) openDetail(button.dataset.open, button.hasAttribute('data-show-receipt'));
});
window.addEventListener('hashchange', () => {
  setView(location.hash.slice(1));
  if (currentView === 'policies') void policies.refresh();
});
receiptDialog.addEventListener('close', () => {
  editingId = null;
  if (receiptUploadUrl) {
    URL.revokeObjectURL(receiptUploadUrl);
    receiptUploadUrl = undefined;
  }
  $('receipt-form-photo-image').removeAttribute('src');
  $('email-download').removeAttribute('href');
  $('email-preview').textContent = '';
});
receiptDialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
detailDialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
try {
  const account = await loadAccount();
  if (account) {
    $('account-name').textContent = account.username;
    $('settings-email').value = account.email || '';
    setMfaEnabled(account.mfaEnabled);
    await Promise.all([load(account.importLegacy), policies.refresh(), coverage.refresh(), budgets.load(), receiptLibrary.loadEntries().catch(() => {})]);
    render();
    setView(location.hash.slice(1));
    $('app-shell').hidden = false;
  }
} catch {
  $('account-startup-error').hidden = false;
} finally {
  document.documentElement.dataset.appReady = '';
  window.dispatchEvent(new Event('purchasepilot-ready'));
}

