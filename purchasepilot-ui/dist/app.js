import { STORAGE_KEY, CATEGORIES, categoryColor, today, localDate, daysUntil, money, dateLabel, centsFromInput, validatePurchase, validDate, isRecord, receiptDisplay, purchaseLabel, needsPurchaseName } from './model.js';
import { receiptImageUrl, receiptPdfPreview, setupReceiptLibrary } from './receipt-library.js';
import { setupPolicyDocuments } from './policy-documents.js';
import { setupCardBenefits } from './card-benefits.js';
import { setupCoverage } from './coverage.js';
import { downloadSensitive, fetchAccountData, loadAccount, requireSensitiveAccess } from './account-session.js';
import { setupAccountMfa } from './account-mfa.js';
import { setupBudgets } from './budgets.js';
import { setupBackup } from './backup.js';
import { setupAssistant } from './assistant.js';
import { setupRefunds } from './refunds.js';
import { prefersReducedMotion, setupSettings } from './settings.js';
import { setupAutomaticGmail } from './gmail-auto.js';
import { renderPurchaseNotes, setupPurchaseNotes } from './purchase-notes.js';

const $ = id => document.getElementById(id);
const settings = setupSettings((previous, current) => {
  if (current.purchaseSort !== previous.purchaseSort) $('purchase-sort').value = current.purchaseSort;
  if (current.purchaseSort !== previous.purchaseSort || current.recentPurchaseCount !== previous.recentPurchaseCount) renderTable();
});
const setMfaEnabled = setupAccountMfa();
const form = $('receipt-form');
setupPurchaseNotes(form.elements.notes);
const receiptDialog = $('receipt-dialog');
const detailDialog = $('detail-dialog');
const policies = setupPolicyDocuments(make);
const cardBenefits = setupCardBenefits(make);
let purchases = [];
let categoryNames = CATEGORIES;
const refunds = setupRefunds({ make, getPurchases: () => purchases, onChange: render, notify: showNotice, openPurchase: openDetail });
const budgets = setupBudgets(() => purchases, refunds.spending, {
  getCategories: () => categoryNames,
  onCategoriesChange: applyCategoryOptions,
});
const coverage = setupCoverage({ make, getPurchases: () => purchases, openPurchase: openDetail, onChange() {
  render();
  renderReceiptCoverage();
  if (receiptDialog.open) renderPurchaseWarranty();
  if (detailDialog.open) renderLinkedCoverage();
  void receiptLibrary.refresh().catch(() => {});
} });
let editingId = null;
let receiptImageId;
let receiptEmailId;
let receiptDateFallback;
let receiptFileType;
let receiptCoverage;
let receiptUploadUrl;
let reviewedUploadId;
let deletingReviewedUpload = false;
let editingHistory = false;
const selectedHistory = new Set();
let receiptUploadedAt;
let currentView = 'overview';
let viewMotion;
let noticeTimer;
let purchaseVersion;
let saving = false;
let dismissedAttention = new Set();
let clearingAttention = false;
const emailReviewIds = new Set();
let reviewingEmail;
let advanceEmailReview = false;
const returnStatuses = {
  open: 'Not returned',
  pending: 'Returned · Refund pending',
  received: 'Returned · Refund received',
};
const linkedReturnStatuses = { ...returnStatuses, partial: 'Returned · Partial refund received' };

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
function iconFor(category) {
  const icons = { Electronics: '▣', Clothing: '◈', Home: '⌂', Groceries: '♧', Food: '🍴', Health: '✚', Other: '▤' };
  return Object.hasOwn(icons, category) ? icons[category] : icons.Other;
}

function applyCategoryOptions(names) {
  categoryNames = names;
  const filter = $('category-filter');
  const receipt = form.elements.category;
  const preferences = document.querySelector('select[name="defaultCategory"]');
  const filterValue = filter.value;
  const receiptValue = receipt.value;
  for (const select of [filter, receipt, preferences]) {
    select.replaceChildren(...(select === filter ? [new Option('All categories', '')] : []),
      ...names.map(name => new Option(name, name)));
  }
  filter.value = names.includes(filterValue) ? filterValue : '';
  receipt.value = names.includes(receiptValue) ? receiptValue : 'Other';
  preferences.value = names.includes(settings.values.defaultCategory) ? settings.values.defaultCategory : 'Other';
}

async function loadCategoryOptions() {
  try {
    const response = await fetchAccountData('/api/categories');
    if (response.ok) return await response.json();
  } catch { /* Existing categories from purchases can still be displayed. */ }
  return [...new Set([...CATEGORIES, ...purchases.map(purchase => purchase.category)])];
}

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

function purchasesThisMonth() {
  const month = today().slice(0, 7);
  return purchases.filter(purchase => purchase.date.startsWith(month));
}

function returnsClosingSoon() {
  return purchases.filter(purchase => {
    if (purchase.returned || !purchase.returnBy) return false;
    const remaining = daysUntil(purchase.returnBy);
    return remaining >= 0 && remaining <= 7;
  });
}

function activeWarranties() {
  const currentDay = today();
  return {
    receipts: purchases.filter(purchase => purchase.warrantyEnd >= currentDay),
    plans: coverage.list().filter(plan => plan.ends >= currentDay && (!plan.starts || plan.starts <= currentDay)),
  };
}

function renderStats() {
  const thisMonth = purchasesThisMonth();
  $('month-spend').textContent = money(thisMonth.reduce((sum, p) => sum + refunds.spending(p), 0));
  $('month-count').textContent = `${thisMonth.length} ${thisMonth.length === 1 ? 'purchase' : 'purchases'}`;
  $('returns-count').textContent = countLabel(returnsClosingSoon().length);
  const { receipts, plans } = activeWarranties();
  $('warranties-count').textContent = countLabel(receipts.length + plans.length);
}

function protectionPlanLabel(plan) {
  const purchase = purchases.find(item => item.id === plan.purchaseId);
  return (purchase && !needsPurchaseName(purchase) && purchaseLabel(purchase)) || plan.product?.trim() ||
    (purchase && purchaseLabel(purchase)) || plan.plan;
}

function openDashboardSummary(kind) {
  const dialog = $('dashboard-summary-dialog');
  const content = $('dashboard-summary-content');
  const purchaseEntry = (purchase, date, detail) => ({
    name: purchaseLabel(purchase), date, detail, open: () => openDetail(purchase.id),
  });
  let title, description, empty, entries;
  if (kind === 'month') {
    title = 'Purchases this month';
    description = `${$('month-spend').textContent} in spending after returns and refunds.`;
    empty = 'No purchases this month.';
    entries = purchasesThisMonth().sort(purchaseSort).map(purchase =>
      purchaseEntry(purchase, purchase.date, money(refunds.spending(purchase))));
  } else if (kind === 'returns') {
    title = 'Returns closing soon';
    description = 'Open returns with deadlines within the next 7 days.';
    empty = 'No returns are due within the next 7 days.';
    entries = returnsClosingSoon().sort((a, b) => a.returnBy.localeCompare(b.returnBy)).map(purchase =>
      purchaseEntry(purchase, purchase.returnBy, deadlineTiming(purchase.returnBy)));
  } else {
    title = 'Active warranties';
    description = 'Current purchase warranties and saved protection plans.';
    empty = 'No active warranties or protection plans.';
    const { receipts, plans } = activeWarranties();
    entries = [
      ...receipts.map(purchase => purchaseEntry(purchase, purchase.warrantyEnd, 'Purchase warranty')),
      ...plans.map(plan => ({ name: protectionPlanLabel(plan), date: plan.ends, detail: 'Protection plan', open: () => coverage.openById(plan.id) })),
    ].sort((a, b) => a.date.localeCompare(b.date));
  }
  $('dashboard-summary-title').textContent = title;
  $('dashboard-summary-description').textContent = description;
  content.replaceChildren();
  if (!entries.length) content.append(make('p', '', empty));
  else {
    const list = make('ul', 'dashboard-summary-list');
    for (const entry of entries) {
      const row = make('li');
      const button = make('button', 'reminder');
      button.type = 'button';
      const copy = make('span', 'reminder-copy');
      copy.append(make('strong', '', entry.name), make('small', '', dateLabel(entry.date, true)));
      button.append(copy, make('span', 'dashboard-summary-value', entry.detail));
      button.addEventListener('click', () => {
        dialog.close();
        void entry.open();
      });
      row.append(button);
      list.append(row);
    }
    content.append(list);
  }
  dialog.showModal();
}

function eligiblePurchases() {
  if (currentView === 'purchases') {
    const sort = $('purchase-sort').value;
    if (sort === 'purchased-newest') return [...purchases].sort(purchaseSort);
    if (sort === 'purchased-oldest') return [...purchases].sort((a, b) => purchaseSort(b, a));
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

function purchaseHistoryFilter() {
  const period = $('purchase-period').value;
  const added = $('date-field').value === 'addedAt';
  const type = $('purchase-photo-filter').value;
  const minimum = Math.round($('price-from').valueAsNumber * 100);
  const maximum = Math.round($('price-through').valueAsNumber * 100);
  let from = '', through = '', prefix = '';
  const day = today();
  const start = new Date(day + 'T12:00:00');
  if (period === 'week') {
    start.setDate(start.getDate() - 6);
    from = localDate(start);
    through = day;
  } else if (period === 'current') prefix = day.slice(0, 7);
  else if (period === 'previous') {
    start.setDate(0);
    prefix = localDate(start).slice(0, 7);
  } else if (period === 'range') {
    from = $('purchase-from').value;
    through = $('purchase-through').value;
  } else if (period) prefix = $(`purchase-added-${period}`).value;
  const error = from && through && from > through ? 'Choose an end date on or after the start date.'
    : minimum > maximum ? 'Choose a maximum total at least as high as the minimum.' : '';
  $('filter-error').textContent = error;
  $('filter-error').hidden = !error;
  return p => {
    if (p.cents < minimum || p.cents > maximum) return false;
    const date = added ? (p.addedAt ? localDate(new Date(p.addedAt)) : '') : p.date;
    if ((prefix && !date.startsWith(prefix)) || (from && date < from) || (through && (!date || date > through))) return false;
    const image = Boolean(p.receiptImageId && p.receiptFileType !== 'application/pdf');
    switch (type) {
      case 'with': return image;
      case 'without': return !image;
      case 'pdf': return Boolean(p.receiptImageId && p.receiptFileType === 'application/pdf');
      case 'email': return Boolean(p.receiptEmailId);
      case 'none': return !p.receiptEmailId && !p.receiptImageId;
      default: return true;
    }
  };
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
  const matchesHistory = isPurchases ? purchaseHistoryFilter() : null;
  const visible = currentView === 'overview' ? eligible.slice(0, Number(settings.values.recentPurchaseCount)) : eligible.filter(p =>
    (!query || `${p.item} ${p.store}`.toLowerCase().includes(query)) &&
    (!category || p.category === category) &&
    (!matchesHistory || matchesHistory(p)));
  if (isPurchases) $('filtered-amount').textContent = money(visible.reduce((sum, p) => sum + p.cents, 0));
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
  const toggle = $('toggle-history-filters');
  toggle.hidden = !isPurchases;
  $('purchase-history-filters').hidden = !isPurchases || toggle.getAttribute('aria-expanded') !== 'true';
  $('history-subtotal').hidden = !isPurchases;
  const active = ['purchase-period', 'purchase-photo-filter', 'price-from', 'price-through'].filter(id => $(id).value).length;
  toggle.textContent = (toggle.getAttribute('aria-expanded') === 'true' ? 'Hide filters' : 'More filters') + (active ? ' (' + active + ')' : '');
  const itemHeading = $('purchase-item-heading');
  const storeHeading = $('purchase-store-heading');
  if (isPurchases && storeHeading.nextElementSibling !== itemHeading) itemHeading.before(storeHeading);
  if (!isPurchases && itemHeading.nextElementSibling !== storeHeading) storeHeading.before(itemHeading);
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
  const currentDay = today();
  const coveredPurchases = new Set(coverage.list().map(plan => plan.purchaseId));
  for (const p of visible) {
    const tr = document.createElement('tr');
    const itemCell = document.createElement('td');
    const item = make('button', 'item-button');
    item.type = 'button'; item.dataset.open = p.id;
    const label = purchaseLabel(p);
    const thumbnail = make('span', 'item-icon', iconFor(p.category));
    thumbnail.style.setProperty('--category-color', categoryColor(p.category));
    thumbnail.setAttribute('aria-hidden', 'true');
    item.append(thumbnail, make('span', '', label));
    itemCell.append(item);
    if (refunds.tracked(p)) itemCell.append(make('span', 'refund-badge purchase-refund-badge', 'Refund'));
    if (!isWarranties && (p.warrantyEnd || coveredPurchases.has(p.id))) {
      const warrantyLabel = p.warrantyEnd && coveredPurchases.has(p.id) ? 'Warranty & protection' :
        p.warrantyEnd ? (p.warrantyEnd < currentDay ? 'Warranty expired' : 'Warranty') : 'Protection plan';
      itemCell.append(make('span', 'purchase-warranty-badge', warrantyLabel));
    }
    const store = make('td', '', overview ? '' : p.store);
    store.hidden = overview;
    const date = make('td', '', dateLabel(isReturns ? p.returnBy : isWarranties ? p.warrantyEnd : p.date, true));
    if (isReturns && p.returnBy && !p.returned) {
      date.append(make('small', 'return-timing', deadlineTiming(p.returnBy)));
    }
    const amount = make('td', 'amount', money(p.cents));
    const actionCell = make('td', isPurchases || isTrackingView ? 'row-action purchase-row-actions' : 'row-action');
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
    if (isWarranties && (p.receiptImageId || p.receiptEmailId)) {
      const receipt = make('button', 'link-button', 'View receipt');
      receipt.type = 'button';
      receipt.dataset.open = p.id;
      receipt.dataset.showReceipt = '';
      receipt.setAttribute('aria-label', `View receipt for ${p.item}`);
      actionCell.append(receipt);
    }
    if (isPurchases) tr.append(store, itemCell);
    else tr.append(itemCell, store);
    tr.append(date, amount, actionCell);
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
    if (isReturns) {
      const linkedRefund = refunds.forPurchase(p);
      const status = make('td', '', returnStatuses[returnStatus(p)]);
      if (linkedRefund) {
        const viewRefund = make('button', 'link-button', 'View refund');
        viewRefund.type = 'button';
        viewRefund.addEventListener('click', () => {
          location.hash = 'refunds';
          setView('refunds');
          refunds.open(linkedRefund.id);
        });
        actionCell.append(viewRefund);
        if (p.returned && returnStatus(p) !== 'received') {
          status.textContent = linkedReturnStatuses[refunds.returnProgress(p)];
        }
      }
      tr.insertBefore(status, actionCell);
    }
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
  const totals = new Map();
  purchases.forEach(p => totals.set(p.category, (totals.get(p.category) || 0) + refunds.spending(p)));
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
    const color = categoryColor(category);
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
  const background = entries.length === 1 ? categoryColor(entries[0][0]) : entries.length ? `conic-gradient(${stops.join(', ')})` : '';
  chart.style.setProperty('--spending-slices', background);
  layout.append(chart, legend);
  host.append(layout);
}

function renderReminders() {
  for (const [hostId, field, empty] of [['return-list', 'returnBy', 'No upcoming return deadlines.'], ['warranty-list', 'warrantyEnd', 'No active warranty dates saved.']]) {
    const host = $(hostId); host.replaceChildren();
    const matches = purchases.filter(p => p[field] && daysUntil(p[field]) >= 0 && (field !== 'returnBy' || !p.returned))
      .map(p => ({ label: purchaseLabel(p), date: p[field], icon: iconFor(p.category), open: () => openDetail(p.id) }));
    if (field === 'warrantyEnd') {
      for (const plan of coverage.list().filter(plan => plan.ends && daysUntil(plan.ends) >= 0)) {
        matches.push({ label: protectionPlanLabel(plan), date: plan.ends, icon: '♢', open: () => coverage.openById(plan.id) });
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
    if (totals.has(month)) totals.set(month, totals.get(month) + refunds.spending(purchase));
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

async function loadAttentionDismissals() {
  try {
    const response = await fetchAccountData('/api/attention/dismissals');
    if (!response.ok) throw new Error('Could not load cleared reminders.');
    dismissedAttention = new Set(await response.json());
  } catch {
    $('attention-status').textContent = 'Could not load cleared reminders.';
  }
}

async function clearAttention(keys) {
  if (clearingAttention || !keys.length) return;
  clearingAttention = true;
  const controls = [$('clear-attention'), ...$('attention-list').querySelectorAll('.attention-clear')];
  const hadFocus = controls.includes(document.activeElement);
  for (const control of controls) control.disabled = true;
  const status = $('attention-status');
  status.className = 'sr-only';
  try {
    const response = await fetchAccountData('/api/attention/dismissals', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(keys),
    });
    if (!response.ok) throw new Error('Could not clear reminders.');
    dismissedAttention = new Set(await response.json());
    status.textContent = keys.length === 1 ? 'Reminder cleared.' : `${keys.length} reminders cleared.`;
  } catch {
    status.className = 'attention-status-error';
    status.textContent = 'Could not clear reminders. Try again.';
  } finally {
    clearingAttention = false;
    renderAttention();
    if (hadFocus) ($('attention-list').querySelector('.attention-clear') || $('attention-title')).focus({ preventScroll: true });
  }
}

function receiptAttention(item) {
  const { label, kind, timing, hasDetails } = receiptDisplay(item);
  return {
    key: 'receipt:' + item.id,
    label,
    meta: [hasDetails || item.name ? kind : '', timing, item.review?.possibleDuplicate && 'Possible duplicate'].filter(Boolean).join(' · '),
    open: () => emailReviewIds.has(item.id) ? reviewNextEmail(item.id) : receiptLibrary.openReceipt(item.id),
  };
}

function renderAttention() {
  const host = $('attention-list');
  const clearAll = $('clear-attention');
  host.replaceChildren();
  clearAll.hidden = true;
  if (!purchaseVersion) {
    host.append(make('p', 'muted-text', 'Follow-up items could not be checked because purchases are unavailable.'));
    return;
  }
  const receiptIds = new Set(purchases.flatMap(item => [item.receiptImageId, item.receiptEmailId]).filter(Boolean));
  for (const plan of coverage.list()) if (plan.sourceReceiptId) receiptIds.add(plan.sourceReceiptId);
  const purchaseIds = new Set(purchases.map(item => item.id));
  const receipts = receiptLibrary.list();
  if (receipts) {
    const pendingEmails = new Set(receipts.filter(item => item.type === 'message/rfc822' && !receiptIds.has(item.id) &&
      !dismissedAttention.has('receipt:' + item.id)).map(item => item.id));
    emailReviewIds.clear();
    for (const id of pendingEmails) emailReviewIds.add(id);
  }
  const count = emailReviewIds.size;
  $('email-import-notice').hidden = !count;
  $('email-review-count').textContent = count === 1 ? 'One imported email needs ' : count ? count + ' imported emails need ' : '';
  const groups = [
    { title: 'Refunds requiring action', action: 'Review', items: refunds.attention() },
    { title: 'Receipts to review', action: 'Review', items: (receipts || []).filter(item => !receiptIds.has(item.id)).map(receiptAttention) },
    { title: 'Unlinked coverage', action: 'Link', items: coverage.list().filter(item => !purchaseIds.has(item.purchaseId))
      .map(item => ({ key: 'coverage:' + item.id, label: item.plan, meta: item.provider, open: () => coverage.openById(item.id) })) },
    { title: 'Pending return refunds', action: 'View', items: purchases.filter(item => returnStatus(item) === 'pending' && !refunds.coversLegacy(item)).sort(purchaseSort)
      .map(item => ({ key: 'refund:' + item.id, label: `${item.store} · ${money(item.cents)}`, meta: item.item, open: () => openDetail(item.id) })) },
  ].map(group => ({ ...group, items: group.items.filter(item => !dismissedAttention.has(item.key)) }))
    .filter(group => group.items.length);

  if (!receipts) host.append(make('p', 'muted-text', 'Receipt status is unavailable. Open Receipt Library to try again.'));
  if (!coverage.isLoaded()) host.append(make('p', 'muted-text', 'Coverage status is unavailable.'));
  if (!groups.length) {
    if (receipts && coverage.isLoaded()) host.append(make('p', 'muted-text', 'You’re all caught up.'));
    return;
  }
  clearAll.hidden = false;
  clearAll.disabled = clearingAttention;
  clearAll.onclick = () => clearAttention(groups.flatMap(group => group.items.map(item => item.key)));
  for (const group of groups) {
    const section = make('section', 'attention-group');
    const heading = make('h3', '', `${group.title} (${group.items.length})`);
    const list = make('ul', 'attention-items');
    for (const item of group.items) {
      const row = make('li');
      const button = make('button', 'attention-action');
      const description = make('span', 'attention-description', item.label);
      if (item.meta) description.append(make('small', 'attention-meta', item.meta));
      button.type = 'button';
      button.addEventListener('click', item.open);
      button.append(description, make('strong', '', group.action));
      const clear = make('button', 'link-button attention-clear', 'Clear');
      clear.type = 'button';
      clear.disabled = clearingAttention;
      clear.setAttribute('aria-label', 'Clear reminder for ' + item.label);
      clear.addEventListener('click', () => clearAttention([item.key]));
      row.append(button, clear);
      list.append(row);
    }
    section.append(heading);
    section.append(list);
    host.append(section);
  }
}

function render() {
  refunds.render();
  budgets.render();
  renderStats(); renderTable(); renderCategories(); renderSpendingTrend(); renderReminders(); renderAttention(); coverage.render();
}

function watchLocalDay() {
  let renderedDay = today();
  let timer;
  function checkDay() {
    clearTimeout(timer);
    const nextDay = new Date();
    const currentDay = localDate(nextDay);
    if (currentDay !== renderedDay) {
      renderedDay = currentDay;
      render();
    }
    nextDay.setHours(24, 0, 0, 0);
    timer = setTimeout(checkDay, Math.max(1, nextDay.getTime() - Date.now()));
  }
  window.addEventListener('focus', checkDay);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkDay(); });
  checkDay();
}

function addOverviewHelp() {
  const sections = [
    ['#returns-title', 'The next four return deadlines for purchases you haven’t marked as returned. Select a purchase to update its status.'],
    ['#warranty-title', 'The next four saved expiration dates for purchase warranties and imported protection plans. Select a reminder to see the details.'],
    ['#attention-title', 'Review refund actions, receipts, and protection plans here. Clearing a reminder hides it from Dashboard.'],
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
  if (!['overview', 'purchases', 'returns', 'refunds', 'warranties', 'policies', 'budgets', 'settings'].includes(view)) view = 'overview';
  const changed = currentView !== view;
  currentView = view;
  if (view !== 'overview') document.querySelector('.overview-help-popover:popover-open')?.hidePopover();
  document.documentElement.dataset.section = view;
  const isPurchaseList = ['purchases', 'returns', 'warranties'].includes(view);
  const titles = { budgets: ['Budgets', 'Set overall and category spending limits for each period.'], overview: ['Dashboard', 'See spending, refunds, and upcoming deadlines.'], purchases: ['Purchases', 'Find purchases and manage their receipts.'], returns: ['Returns & Refunds', 'Track return deadlines, refund requests, and money received.'], warranties: ['Warranties', 'Check expiration dates and find your original receipts.'], policies: ['Cards & Policies', 'See what your credit cards earn, find issuer offers, and keep policy documents handy.'], settings: ['Settings', 'Manage your preferences, account, and receipt data.'] };
  const tracking = view === 'returns' || view === 'refunds';
  const [title, subtitle] = titles[tracking ? 'returns' : view];
  $('page-title').textContent = title; $('page-subtitle').textContent = subtitle;
  $('purchases-title').textContent = view === 'returns' ? 'Tracked returns' : view === 'warranties' ? 'Tracked warranties' : view === 'purchases' ? 'Purchase history' : 'Recent purchases';
  $('settings-panel').hidden = view !== 'settings';
  $('policy-panel').hidden = view !== 'policies';
  if (changed) cardBenefits.setVisible(view === 'policies');
  $('coverage-panel').hidden = view !== 'warranties';
  $('budget-manager').hidden = view !== 'budgets';
  $('refunds-page').hidden = view !== 'refunds';
  $('returns-refunds-tabs').hidden = !tracking;
  const hidePurchases = ['budgets', 'settings', 'policies', 'refunds'].includes(view);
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
  if (view === 'purchases') {
    if (filters.nextElementSibling !== $('table-wrap')) $('table-wrap').before(filters);
  } else if ($('no-matches').nextElementSibling !== filters) $('no-matches').after(filters);
  for (const link of $('nav').querySelectorAll('[data-view]')) {
    const active = link.dataset.view === (tracking ? 'returns' : view);
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  for (const tab of $('returns-refunds-tabs').querySelectorAll('[data-tracking-view]')) {
    if (tab.dataset.trackingView === view) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  renderTable();
  if (changed) {
    viewMotion?.cancel();
    if (!prefersReducedMotion()) {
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

function renderReceiptCoverage() {
  const box = $('receipt-coverage-suggestion');
  const source = receiptEmailId || (receiptFileType === 'application/pdf' && receiptImageId);
  const saved = coverage.list().find(plan => plan.sourceReceiptId === source && source);
  $('delete-reviewed-upload').hidden = !reviewedUploadId || Boolean(saved);
  box.hidden = !source || (!receiptCoverage && !saved);
  if (box.hidden) return;
  const plan = saved || receiptCoverage;
  $('receipt-coverage-summary').textContent = (saved ? 'Saved coverage: ' : 'Protection plan found: ') + plan.plan;
  $('receipt-coverage-review').textContent = saved ? 'View protection plan' : 'Review protection plan';
}

const emailDateLabel = source => ({
  'email-received': 'Date received in email',
  'email-sent': 'Date sent in email',
})[source];

function updateBudgetExclusions() {
  $('purchase-budget-choices').hidden = form.elements.budgetMode.value !== 'selected';
}

function renderBudgetExclusions(purchase) {
  const choices = budgets.choices();
  const selected = new Set(purchase?.excludedBudgetIds);
  const exclusions = $('purchase-budget-choices');
  exclusions.replaceChildren();
  for (const { id, label } of choices || []) {
    const choice = make('label', 'policy-choice', 'Exclude from ' + label.toLowerCase() + ' budget');
    const input = make('input');
    input.type = 'checkbox';
    input.value = id;
    input.checked = selected.has(id);
    choice.prepend(input);
    exclusions.append(choice);
  }
  const hasExclusions = choices ? choices.some(choice => selected.has(choice.id)) : selected.size > 0;
  const specific = form.elements.budgetMode.querySelector('[value="selected"]');
  specific.disabled = !choices?.length && !hasExclusions;
  form.elements.budgetMode.value = (purchase ? purchase.countTowardsBudget === false : !settings.values.countNewPurchases)
    ? 'none' : hasExclusions ? 'selected' : 'all';
  if (!choices && hasExclusions) exclusions.textContent = 'Saved budget exclusions are preserved while budgets are unavailable.';
  updateBudgetExclusions();
}

function renderPurchaseWarranty() {
  $('purchase-link-warranty').hidden = !editingId;
  renderLinkedCoverage($('purchase-linked-coverage'), editingId);
}

async function openForm(p = null, image = null, fields = null, draft = null) {
  if (draft && ['date', 'returnBy', 'warrantyEnd'].some(name => draft[name] && !validDate(draft[name]))) {
    throw new Error('Please ask again with valid purchase and deadline dates.');
  }
  if (p) {
    p = await privatePurchase(p);
    if (!p) return;
  }
  editingId = p?.id || null;
  const email = image?.type === 'message/rfc822';
  receiptImageId = p?.receiptImageId || (!email && image?.id);
  receiptEmailId = p?.receiptEmailId || (email && image.id);
  receiptFileType = p?.receiptFileType || (image?.type === 'application/pdf' ? image.type : undefined);
  receiptCoverage = fields?.coverage;
  reviewedUploadId = !p ? image?.id : undefined;
  renderReceiptCoverage();
  const pdf = receiptFileType === 'application/pdf';
  receiptUploadedAt = image?.createdAt;
  form.reset(); $('form-error').hidden = true;
  if (!p) form.elements.category.value = settings.values.defaultCategory;
  renderBudgetExclusions(p);
  renderPurchaseWarranty();
  policies.renderEditor(p);
  form.elements.date.value = p?.date || fields?.date || (image ? '' : today());
  const emailDateSource = p?.purchaseDateSource || fields?.dateSource;
  receiptDateFallback = emailDateSource ? { date: form.elements.date.value, source: emailDateSource } : undefined;
  form.elements.date.max = today();
  if (p) for (const field of ['store', 'item', 'category', 'payment', 'returnBy', 'warrantyEnd', 'notes']) form.elements.namedItem(field).value = p[field] || '';
  form.elements.amount.value = p ? (p.cents / 100).toFixed(2) : fields?.amount || '';
  if (fields?.store) form.elements.store.value = fields.store;
  if (fields) form.elements.namedItem('item').value = fields.item || (fields.store ? `Receipt from ${fields.store}` : 'Scanned receipt');
  if (email && fields) {
    form.elements.notes.value = fields.notes || '';
    form.elements.payment.value = fields.payment || '';
  }
  if (categoryNames.includes(fields?.category)) form.elements.category.value = fields.category;
  if (fields?.returnBy) form.elements.returnBy.value = fields.returnBy;
  if (fields?.warrantyEnd) form.elements.warrantyEnd.value = fields.warrantyEnd;
  $('receipt-form-options').open = settings.values.expandReceiptDetails || !fields ||
    Boolean(fields.returnBy || fields.warrantyEnd || (email && (fields.notes || fields.payment)));
  $('receipt-form-guidance').textContent = fields ?
    'Compare the suggested fields with the original. Save the purchase to clear its review reminder.' :
    pdf && image ? 'No receipt details could be read from this PDF. Use the original PDF to enter them manually.' :
      image ? 'Enter the purchase details and save to clear this receipt’s review reminder.' : 'Enter the details from your purchase.';
  if (image?.review?.possibleDuplicate) {
    $('receipt-form-guidance').textContent = 'A purchase with the same merchant, date, and amount is already saved. Compare it before adding this receipt.';
  }
  if (receiptDateFallback) $('receipt-form-guidance').textContent += ' Purchase date uses the ' +
    emailDateLabel(receiptDateFallback.source).toLowerCase() + '.';
  const photoDetails = $('receipt-form-photo');
  const photo = $('receipt-form-photo-image');
  photoDetails.hidden = Boolean(p) || (!receiptImageId && !receiptEmailId);
  photoDetails.open = Boolean((fields || pdf) && !photoDetails.hidden);
  photoDetails.querySelector('summary').textContent = receiptEmailId ? 'Original email' : pdf ? 'Original PDF' : 'Original receipt';
  photo.hidden = !receiptImageId || pdf;
  $('email-preview').textContent = fields?.preview || '';
  $('email-preview').hidden = !fields?.preview;
  const download = $('email-download');
  const documentId = receiptEmailId || (pdf && receiptImageId);
  download.hidden = !documentId;
  download.textContent = pdf ? 'Download original PDF' : 'Download original email';
  download.download = pdf ? 'receipt.pdf' : 'confirmation.eml';
  if (receiptUploadUrl) URL.revokeObjectURL(receiptUploadUrl);
  receiptUploadUrl = image?.localFile ? URL.createObjectURL(image.localFile) : undefined;
  if (!photoDetails.hidden && documentId) download.href = receiptUploadUrl || receiptImageUrl(documentId);
  else download.removeAttribute('href');
  receiptDialog.classList.toggle('receipt-edit', Boolean(p));
  receiptDialog.classList.toggle('receipt-review', !p && photoDetails.open);
  receiptDialog.classList.toggle('receipt-pdf-review', !photoDetails.hidden && pdf);
  const pdfPreview = $('receipt-pdf-preview');
  pdfPreview.hidden = !pdf;
  pdfPreview.replaceChildren();
  if (!photoDetails.hidden && pdf) pdfPreview.append(receiptPdfPreview(receiptImageId, receiptUploadUrl, Boolean(image)));
  if (!photoDetails.hidden && !photo.hidden) photo.src = receiptUploadUrl || receiptImageUrl(receiptImageId);
  else photo.removeAttribute('src');
  $('dialog-title').textContent = p ? 'Edit Receipt' : fields || pdf ? 'Review Receipt' : 'Add Receipt Manually';
  $('save-button').textContent = p ? 'Save Changes' : 'Save Receipt';
  if (draft) {
    for (const name of ['store', 'item', 'date', 'amount', 'category', 'returnBy', 'warrantyEnd']) {
      if (draft[name] === null) continue;
      const input = form.elements.namedItem(name);
      input.value = input.maxLength > 0 ? draft[name].slice(0, input.maxLength) : draft[name];
    }
    $('receipt-form-guidance').textContent = 'Review the suggested changes before saving.';
  }
  receiptDialog.showModal();
  const missing = fields && ['store', 'date', 'amount'].find(name => !form.elements.namedItem(name).value);
  form.elements.namedItem(missing || 'store').focus();
}

function closeForm() {
  if (saving || deletingReviewedUpload) return;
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
  if (saving || deletingReviewedUpload) return;
  const data = formData();
  const error = validatePurchase(data, categoryNames);
  if (error) { $('form-error').textContent = error; $('form-error').hidden = false; const missing = [...form.querySelectorAll('[required]')].find(input => !input.value.trim()); if (missing) missing.focus(); return; }
  const previous = purchases.find(p => p.id === editingId);
  const record = { ...previous, id: editingId || (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`), store: data.store, item: data.item, date: data.date, cents: centsFromInput(data.amount), category: data.category, payment: data.payment, returnBy: data.returnBy, warrantyEnd: data.warrantyEnd, notes: data.notes, returned: previous?.returned || false, ...(receiptImageId && { receiptImageId }) };
  record.countTowardsBudget = data.budgetMode !== 'none';
  const excludedBudgets = data.budgetMode === 'selected'
    ? budgets.choices() ? [...$('purchase-budget-choices').querySelectorAll('input:checked')].map(input => input.value)
      : previous?.excludedBudgetIds || []
    : [];
  if (excludedBudgets.length) record.excludedBudgetIds = excludedBudgets;
  else delete record.excludedBudgetIds;
  if (!editingId) record.addedAt = receiptUploadedAt || new Date().toISOString();
  if (receiptEmailId) record.receiptEmailId = receiptEmailId;
  if (receiptDateFallback?.date === data.date) record.purchaseDateSource = receiptDateFallback.source;
  else delete record.purchaseDateSource;
  if (receiptFileType) record.receiptFileType = receiptFileType;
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
  advanceEmailReview = Boolean(reviewingEmail && reviewedUploadId === reviewingEmail);
  closeForm(); detailDialog.close(); render();
  void receiptLibrary.refresh().catch(() => {});
  showNotice(wasEditing ? 'Receipt updated successfully.' : 'Receipt added successfully.');
}

function detailField(label, value) {
  const field = make('div', 'detail-field');
  field.append(make('small', '', label), make('strong', '', value || '—'));
  return field;
}

async function saveReturnStatus(id, status) {
  const next = purchases.map(item => {
    if (item.id !== id) return item;
    const updated = { ...item, returned: status !== 'open' };
    if (updated.returned) updated.refundStatus = status;
    else delete updated.refundStatus;
    return updated;
  });
  if (!await persist(next)) return false;
  render();
  return true;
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
    select.disabled = save.disabled = true;
    feedback.textContent = 'Saving status…';
    if (await saveReturnStatus(p.id, status)) {
      savedStatus = status;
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

function renderLinkedCoverage(host = $('detail-linked-coverage'), purchaseId = host?.dataset.purchaseId) {
  if (!host) return;
  host.replaceChildren();
  const plans = purchaseId ? coverage.list().filter(item => item.purchaseId === purchaseId) : [];
  host.hidden = !plans.length;
  for (const plan of plans) {
    const button = make('button', 'button secondary', [plan.plan, plan.ends && 'Expires ' + dateLabel(plan.ends, true)].filter(Boolean).join(' · '));
    button.type = 'button';
    button.addEventListener('click', () => coverage.openById(plan.id));
    host.append(button);
  }
}

function purchaseReceiptPreview(id, type) {
  const label = { email: 'email receipt', pdf: 'receipt PDF', photo: 'receipt photo' }[type];
  const preview = make('details', 'purchase-receipt-preview');
  const summary = make('summary', '', 'Preview ' + label);
  const content = make('div', 'receipt-form-preview');
  const status = make('p', 'muted-text');
  status.setAttribute('role', 'status');
  status.hidden = true;
  const original = make('a', 'button secondary', 'Download original ' + (type === 'photo' ? 'photo' : type === 'pdf' ? 'PDF' : 'email'));
  original.href = receiptImageUrl(id);
  original.download = { email: 'confirmation.eml', pdf: 'receipt.pdf', photo: '' }[type];
  original.addEventListener('click', event => downloadSensitive(event, 'library'));
  preview.append(summary, content, status, original);
  let loading = false;
  preview.addEventListener('toggle', async () => {
    const isActive = () => preview.open && preview.closest('dialog[open]');
    if (!isActive() || loading || content.childElementCount) return;
    loading = true;
    try {
      if (!await requireSensitiveAccess('library')) {
        if (isActive()) preview.open = false;
        return;
      }
      if (!isActive()) return;
      status.hidden = false;
      status.textContent = 'Loading receipt…';
      if (type === 'email') {
        const response = await fetchAccountData('/api/receipts/' + encodeURIComponent(id) + '/email');
        if (!response.ok) throw new Error();
        const { preview: text } = await response.json();
        if (!text) throw new Error();
        if (isActive()) content.append(make('pre', 'purchase-email-preview', text));
      } else if (type === 'pdf') {
        content.append(receiptPdfPreview(id, undefined, true));
      } else {
        const photo = make('img', 'receipt-photo');
        photo.alt = 'Original receipt photo';
        photo.addEventListener('error', () => {
          photo.remove();
          status.textContent = 'Could not load the receipt preview.';
          status.hidden = false;
        }, { once: true });
        photo.src = receiptImageUrl(id);
        content.append(photo);
      }
      status.hidden = true;
    } catch {
      status.textContent = 'Could not load the receipt preview.';
      status.hidden = false;
    } finally {
      loading = false;
    }
  });
  return preview;
}

async function openDetail(id, showReceipt = false, fromLibrary = false) {
  const purchase = purchases.find(item => item.id === id);
  if (!purchase) return;
  const p = await privatePurchase(purchase);
  if (!p || detailDialog.open) return;
  const pdf = p.receiptFileType === 'application/pdf';
  const previews = [
    p.receiptEmailId && purchaseReceiptPreview(p.receiptEmailId, 'email'),
    p.receiptImageId && purchaseReceiptPreview(p.receiptImageId, pdf ? 'pdf' : 'photo'),
  ].filter(Boolean);
  detailDialog.classList.toggle('receipt-detail', Boolean(previews.length));
  const host = $('detail-content'); host.replaceChildren();
  const header = make('div', 'dialog-heading detail-header');
  const title = make('h2', '', purchaseLabel(p)); title.id = 'detail-title';
  const navigation = make('div', 'dialog-navigation');
  const back = make('button', 'button secondary', 'Back');
  back.type = 'button';
  back.hidden = !fromLibrary;
  back.addEventListener('click', () => detailDialog.close());
  const close = make('button', 'close-button', '×');
  close.type = 'button';
  close.setAttribute('aria-label', 'Close receipt details');
  close.addEventListener('click', () => {
    detailDialog.close();
    if (fromLibrary) receiptLibrary.close();
  });
  navigation.append(back, close);
  header.append(title, navigation);
  const body = make('div', 'detail-body');
  const fields = make('div', 'detail-grid');
  const date = [dateLabel(p.date, true), emailDateLabel(p.purchaseDateSource)].filter(Boolean).join(' · ');
  const notes = make('div', 'detail-field full');
  notes.append(make('small', '', 'Notes'), renderPurchaseNotes(p.notes));
  fields.append(detailField('Total', money(p.cents)), detailField('Purchase date', date), detailField('Category', p.category), detailField('Payment method', p.payment), detailField('Return deadline', p.returnBy ? dateLabel(p.returnBy, true) : ''), detailField('Warranty expiration', p.warrantyEnd ? dateLabel(p.warrantyEnd, true) : ''), notes);
  body.append(make('p', 'detail-store', p.store), ...previews, fields, returnStatusForm(p));
  const documentActions = make('div', 'receipt-library-actions');
  const addCoverage = make('button', 'button secondary', 'Link warranty or protection plan');
  addCoverage.type = 'button';
  addCoverage.addEventListener('click', () => coverage.openForPurchase(p.id));
  documentActions.append(addCoverage);
  body.append(documentActions);
  const linkedCoverage = make('div', 'receipt-library-actions');
  linkedCoverage.id = 'detail-linked-coverage';
  linkedCoverage.dataset.purchaseId = p.id;
  body.append(linkedCoverage);
  const linkedPolicies = policies.linkedDocuments(p);
  if (linkedPolicies) body.append(linkedPolicies);
  const actions = make('div', 'detail-actions');
  const edit = make('button', 'button primary', 'Edit'); edit.type = 'button'; edit.addEventListener('click', () => { if (!saving) { detailDialog.close(); openForm(p); } });
  const remove = make('button', 'button danger', 'Delete'); remove.type = 'button'; remove.addEventListener('click', () => { if (!saving) deletePurchase(p, previews.some(preview => preview.open), fromLibrary); });
  actions.append(remove, edit);
  host.append(header, body, actions);
  renderLinkedCoverage();
  detailDialog.showModal();
  if (showReceipt && previews.length) previews[0].open = true;
  detailDialog.scrollTop = 0;
  (fromLibrary ? back : close).focus({ preventScroll: true });
}

function deletePurchase(p, showReceipt = false, fromLibrary = false) {
  const fromDetails = detailDialog.open;
  detailDialog.classList.remove('receipt-detail');
  const host = $('detail-content'); host.replaceChildren();
  const header = make('div', 'dialog-heading');
  const body = make('div', 'detail-body');
  const title = make('h2', '', 'Delete purchase?'); title.id = 'detail-title';
  header.append(title);
  const message = `Remove “${p.item}” from your purchase history? This cannot be undone.`;
  body.append(make('p', 'detail-store', p.receiptImageId || p.receiptEmailId
    ? `${message} Its receipt will also be deleted unless another purchase uses it.` : message));
  const error = make('p', 'form-error');
  error.setAttribute('role', 'alert');
  error.hidden = true;
  body.append(error);
  const actions = make('div', 'dialog-actions');
  const cancel = make('button', 'button secondary', 'Keep Purchase'); cancel.type = 'button';
  cancel.addEventListener('click', () => {
    detailDialog.close();
    if (fromDetails) openDetail(p.id, showReceipt, fromLibrary);
  });
  const confirmDelete = make('button', 'button danger confirm-delete', 'Delete Purchase'); confirmDelete.type = 'button';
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
  actions.append(cancel, confirmDelete); host.append(header, body, actions);
  if (!fromDetails) detailDialog.showModal();
  cancel.focus();
}

function updatePurchasePeriod() {
  const period = $('purchase-period').value;
  $('range-from').hidden = $('range-through').hidden = period !== 'range';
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
  getAutoCropDefault: () => settings.values.autoCrop,
  openPurchase: id => openDetail(id, true, true),
  linkedPurchase: id => purchases.find(purchase => purchase.receiptImageId === id || purchase.receiptEmailId === id),
  linkedCoverage: id => coverage.list().find(plan => plan.sourceReceiptId === id),
  openCoverage: id => coverage.openById(id, { fromLibrary: true, closeLibrary: () => receiptLibrary.close() }),
  useReceipt: (image, fields) => openForm(null, image, fields),
  enterManually: () => openForm(),
  onEntriesChange: renderAttention,
  async onRefundImported(id, open) {
    await refunds.load();
    render();
    showNotice('Refund email saved.');
    if (open) {
      location.hash = 'refunds';
      setView('refunds');
      refunds.open(id);
    }
  },
  async onLinksChange() {
    await Promise.all([load(false), coverage.refresh()]);
    render();
  },
});
setupAssistant({
  getDefaultView: () => settings.values.scoutView,
  saveReceipts: receiptLibrary.saveReceipts,
  purchaseSpending: refunds.spending,
  getPurchases: () => {
    if (!purchaseVersion) throw new Error('Saved purchases are unavailable. Reopen PurchasePilot and try again.');
    return purchases;
  },
  open: destination => {
    const view = destination === 'receipts' ? 'purchases' : destination === 'coverage' ? 'warranties' : destination;
    location.hash = view;
    setView(view);
    if (destination === 'receipts') $('open-receipt-library').click();
    if (destination === 'coverage') $('import-coverage').click();
  },
  add: plan => openForm(null, null, null, plan),
  edit: (purchase, plan) => openForm(purchase, null, null, plan),
  detail: purchase => openDetail(purchase.id),
  delete: deletePurchase,
  async refund(purchase, status) {
    if (!purchases.includes(purchase)) throw new Error('That purchase changed. Ask again to review the updated record.');
    if (!await saveReturnStatus(purchase.id, status)) {
      throw new Error($('notice').classList.contains('error') ? $('notice').textContent : 'Could not save the return status.');
    }
    return 'Return status saved.';
  },
  budget: plan => {
    location.hash = 'budgets';
    setView('budgets');
    if (!budgets.openEditor(plan.period, plan)) return 'Open Budgets to review your current limits.';
  },
  export: exportData,
});
$('receipt-form').addEventListener('submit', saveForm);
form.elements.budgetMode.addEventListener('change', updateBudgetExclusions);
$('purchase-link-warranty').addEventListener('click', () => {
  if (editingId && !saving) coverage.openForPurchase(editingId);
});
receiptDialog.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey) return;
  const modified = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  const fieldEnter = !modified && key === 'enter' && event.target instanceof HTMLInputElement;
  if (!fieldEnter && !(modified && (key === 's' || key === 'enter'))) return;
  event.preventDefault();
  if (!event.repeat && !saving && !deletingReviewedUpload) form.requestSubmit($('save-button'));
});
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey) ||
      $('app-shell').hidden || document.querySelector('dialog[open]')) return;
  const key = event.key.toLowerCase();
  if (key !== 'f' && key !== 'n') return;
  event.preventDefault();
  if (event.repeat) return;
  if (key === 'n') {
    $('add-receipt').click();
  } else {
    if (currentView !== 'purchases') {
      location.hash = 'purchases';
      setView('purchases');
    }
    const search = $('purchase-search');
    search.focus();
    search.select();
  }
});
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
setupBackup();
$('email-download').addEventListener('click', event => {
  if (!receiptUploadUrl) void downloadSensitive(event, 'library');
});
$('receipt-coverage-review').addEventListener('click', () => {
  const id = receiptEmailId || (receiptFileType === 'application/pdf' && receiptImageId);
  if (id) void coverage.openFromReceipt(id);
});
$('delete-reviewed-upload').addEventListener('click', async event => {
  const id = reviewedUploadId;
  if (!id || saving || deletingReviewedUpload) return;
  const button = event.currentTarget;
  const saveButton = $('save-button');
  deletingReviewedUpload = button.disabled = saveButton.disabled = true;
  $('form-error').hidden = true;
  let deleted;
  try {
    deleted = await receiptLibrary.deleteUpload(id);
  } catch (error) {
    $('form-error').textContent = error.message || 'Could not delete this upload.';
    $('form-error').hidden = false;
  } finally {
    deletingReviewedUpload = button.disabled = saveButton.disabled = false;
  }
  if (deleted) {
    advanceEmailReview = id === reviewingEmail;
    closeForm();
    showNotice('Receipt upload deleted.');
  }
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
for (const card of document.querySelectorAll('[data-dashboard-summary]')) {
  card.addEventListener('click', () => openDashboardSummary(card.dataset.dashboardSummary));
}
$('category-filter').addEventListener('change', renderTable);
$('toggle-history-filters').addEventListener('click', event => {
  const toggle = event.currentTarget;
  toggle.setAttribute('aria-expanded', String(toggle.getAttribute('aria-expanded') !== 'true'));
  renderTable();
});
$('purchase-history-filters').addEventListener('input', updatePurchasePeriod);
$('reset-purchase-filters').addEventListener('click', () => {
  for (const id of ['purchase-search', 'category-filter', 'purchase-period', 'purchase-photo-filter',
    'purchase-added-day', 'purchase-added-month', 'purchase-added-year', 'purchase-from', 'purchase-through',
    'price-from', 'price-through']) $(id).value = '';
  $('date-field').value = 'date';
  updatePurchasePeriod();
});
document.addEventListener('click', event => {
  const button = event.target.closest('[data-open]');
  if (button) openDetail(button.dataset.open, button.hasAttribute('data-show-receipt'));
});
window.addEventListener('hashchange', () => {
  setView(location.hash.slice(1) || settings.values.startupView);
  if (currentView === 'policies') void policies.refresh();
});
receiptDialog.addEventListener('close', () => {
  editingId = null;
  reviewedUploadId = undefined;
  reviewingEmail = undefined;
  if (receiptUploadUrl) {
    URL.revokeObjectURL(receiptUploadUrl);
    receiptUploadUrl = undefined;
  }
  $('receipt-form-photo-image').removeAttribute('src');
  $('receipt-pdf-preview').replaceChildren();
  $('email-download').removeAttribute('href');
  $('email-preview').textContent = '';
  if (advanceEmailReview) {
    advanceEmailReview = false;
    void receiptLibrary.refresh().then(() => reviewNextEmail()).catch(() => {});
  }
});
receiptDialog.addEventListener('cancel', event => { if (saving || deletingReviewedUpload) event.preventDefault(); });
detailDialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
detailDialog.addEventListener('close', () => {
  if (!detailDialog.open) {
    for (const preview of detailDialog.querySelectorAll('.purchase-receipt-preview')) preview.remove();
  }
});

const gmailForm = $('gmail-connect-form');
const gmailStatus = $('gmail-settings-status');
const gmailDisconnect = $('gmail-disconnect');
const loadAutomaticGmail = setupAutomaticGmail(async result => {
  if (result.purchases) {
    await load(false);
    render();
  }
  if (result.reviewIds?.length) await announceEmailReview();
  const messages = [];
  if (result.purchases) messages.push(result.purchases === 1 ? 'One purchase saved from Gmail.' : result.purchases + ' purchases saved from Gmail.');
  if (result.reviewIds?.length) messages.push(result.reviewIds.length === 1 ? 'One email needs review.' : result.reviewIds.length + ' emails need review.');
  if (messages.length) showNotice(messages.join(' '));
  return messages.join(' ');
}, () => saving);
let gmailSyncTimer;
let syncingGmail = false;

const localEmailStatus = $('local-email-status');
const shortcutButton = $('setup-gmail-shortcut');
const shortcutStatus = $('gmail-shortcut-status');
function localEmailMessage(message) {
  localEmailStatus.textContent = message;
  localEmailStatus.hidden = !message;
}

shortcutButton.addEventListener('click', async () => {
  shortcutButton.disabled = true;
  shortcutStatus.hidden = false;
  try {
    const response = await fetchAccountData('/api/email-import/gmail-shortcut', { method: 'POST' });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not set up the Gmail button.');
    shortcutStatus.textContent = 'In chrome://extensions, enable Developer mode, choose Load unpacked, and select ' + result.path + '. Then click PurchasePilot in Chrome’s toolbar while Gmail is open.';
  } catch (error) {
    shortcutStatus.textContent = error.message;
  } finally {
    shortcutButton.disabled = false;
  }
});

$('open-email-import-folder').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const response = await fetchAccountData('/api/email-import/folder', { method: 'POST' });
    if (!response.ok) throw new Error('Could not open the import folder.');
    localEmailMessage('Import folder opened. Put the downloaded .eml file there.');
  } catch (error) {
    localEmailMessage(error.message);
  } finally {
    button.disabled = false;
  }
});

async function syncLocalEmails() {
  let retry = true;
  try {
    if (saving) return;
    const response = await fetchAccountData('/api/email-import/scan', { method: 'POST' });
    if (!response.ok) throw new Error('The import folder could not be read. PurchasePilot will try again.');
    const result = await response.json();
    retry = result.available;
    $('local-email-settings').hidden = !result.available;
    shortcutButton.hidden = !['setup', 'enabled'].includes(result.gmailShortcut);
    shortcutButton.textContent = result.gmailShortcut === 'enabled' ? 'Open Chrome extension folder' : 'Set up Gmail button';
    if (result.gmailShortcut === 'unavailable') {
      shortcutStatus.hidden = false;
      shortcutStatus.textContent = 'The Gmail shortcut is connected to another PurchasePilot account on this device.';
    }
    if (result.imported || result.purchases || result.refunds || result.duplicates) {
      const messages = [];
      if (result.purchases) {
        await load(false);
        render();
        messages.push(result.purchases === 1 ? 'Purchase saved from Gmail.' : `${result.purchases} purchases saved from Gmail.`);
      }
      if (result.refunds) {
        await refunds.load();
        render();
        messages.push(result.refunds === 1 ? 'Refund email imported.' : result.refunds + ' refund emails imported.');
      }
      if (result.duplicates) messages.push(result.duplicates === 1 ? 'Skipped a duplicate email. PurchasePilot already received it.' :
        `Skipped ${result.duplicates} duplicate emails.`);
      if (result.possibleDuplicates) messages.push('Check Pending Receipts for possible duplicate purchases.');
      if (result.imported) await announceEmailReview();
      const otherPending = result.imported - (result.possibleDuplicates || 0);
      localEmailMessage([...messages, ...(otherPending ? [otherPending === 1 ?
        'One email needs review.' : otherPending + ' emails need review.'] : [])].join(' '));
      if (messages.length) showNotice(messages.join(' '));
    } else if (result.unreadable) {
      localEmailMessage(`Could not read ${result.unreadable} ${result.unreadable === 1 ? 'file' : 'files'}. Use an original .eml file up to 12 MiB.`);
    } else if (result.pending) {
      localEmailMessage('Waiting for the email file to finish downloading…');
    } else if (localEmailStatus.textContent.startsWith('Waiting') || localEmailStatus.textContent.startsWith('Could not read')) {
      localEmailMessage('');
    }
  } catch (error) {
    $('local-email-settings').hidden = false;
    localEmailMessage(error.message);
  } finally {
    if (retry) setTimeout(syncLocalEmails, 2000);
  }
}

function renderGmailConnection({ available, connected, installUrl }) {
  gmailForm.hidden = !available || connected;
  gmailDisconnect.hidden = !connected;
  const install = $('gmail-install');
  install.hidden = !installUrl || connected;
  if (installUrl) install.href = installUrl;
  else install.removeAttribute('href');
  gmailStatus.textContent = connected ? 'Gmail is connected.' :
    available ? 'Open the add-on in Gmail and select Get pairing code.' :
      'Gmail pairing will be available once the PurchasePilot connector and add-on are deployed.';
}

async function requestGmailConnection(options) {
  const response = await fetchAccountData('/api/gmail/connection', options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Could not update Gmail.');
  renderGmailConnection(result);
}

gmailForm.addEventListener('submit', async event => {
  event.preventDefault();
  const button = $('gmail-connect');
  const input = $('gmail-code');
  if (button.disabled) return;
  button.disabled = input.disabled = true;
  gmailStatus.textContent = 'Connecting to Gmail…';
  try {
    await requestGmailConnection({
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: input.value }),
    });
    gmailForm.reset();
    void syncGmailReceipts();
  } catch (error) {
    gmailStatus.textContent = error.message;
  } finally {
    button.disabled = input.disabled = false;
  }
});
gmailDisconnect.addEventListener('click', async () => {
  if (gmailDisconnect.disabled || !window.confirm('Disconnect Gmail and remove any emails still waiting to sync? Receipts already in PurchasePilot will stay in your library.')) return;
  gmailDisconnect.disabled = true;
  try {
    await requestGmailConnection({ method: 'DELETE' });
    clearTimeout(gmailSyncTimer);
  } catch (error) {
    gmailStatus.textContent = error.message;
  } finally {
    gmailDisconnect.disabled = false;
  }
});

$('email-review-link').addEventListener('click', event => {
  event.preventDefault();
  void reviewNextEmail();
});

async function reviewNextEmail(id = emailReviewIds.values().next().value) {
  reviewingEmail = id;
  if (reviewingEmail) await receiptLibrary.reviewEmails([reviewingEmail]);
}

async function announceEmailReview() {
  await receiptLibrary.refresh().catch(() => {});
  renderAttention();
}

async function syncGmailReceipts() {
  if (syncingGmail) return;
  clearTimeout(gmailSyncTimer);
  if (saving) {
    gmailSyncTimer = setTimeout(syncGmailReceipts, 2000);
    return;
  }
  syncingGmail = true;
  let enabled = true;
  try {
    const response = await fetchAccountData('/api/gmail/import', { method: 'POST' });
    if (!response.ok) return;
    const result = await response.json();
    enabled = result.enabled;
    if (result.disconnected) await requestGmailConnection();
    const messages = [];
    if (result.purchases || result.refunds) {
      await Promise.all([result.purchases && load(false), result.refunds && refunds.load()]);
      render();
      if (result.purchases) messages.push(result.purchases === 1 ? 'Purchase saved from Gmail.' : `${result.purchases} purchases saved from Gmail.`);
      if (result.refunds) messages.push(result.refunds === 1 ? 'Refund email imported from Gmail.' : `${result.refunds} refund emails imported from Gmail.`);
    }
    if (result.imported) {
      await announceEmailReview();
    }
    if (result.possibleDuplicates) messages.push('Check Pending Receipts for possible duplicate purchases.');
    if (messages.length) showNotice(messages.join(' '));
  } catch {
    // The next sync can retry a receipt that could not be pulled or acknowledged.
  } finally {
    syncingGmail = false;
    if (enabled) gmailSyncTimer = setTimeout(syncGmailReceipts, 30_000);
  }
}

try {
  const account = await loadAccount();
  if (account) {
    $('account-name').textContent = account.username;
    $('settings-email').value = account.email || '';
    setMfaEnabled(account.mfaEnabled);
    await Promise.all([load(account.importLegacy), policies.refresh(), coverage.refresh(), budgets.load(), settings.load(),
      loadAttentionDismissals(), refunds.load(), receiptLibrary.loadEntries().catch(() => {})]);
    applyCategoryOptions(await loadCategoryOptions());
    $('purchase-sort').value = settings.values.purchaseSort;
    render();
    setView(location.hash.slice(1) || settings.values.startupView);
    $('app-shell').hidden = false;
    watchLocalDay();
    void requestGmailConnection().catch(() => { gmailStatus.textContent = 'Could not load the Gmail connection.'; });
    void loadAutomaticGmail();
    void syncGmailReceipts();
    void syncLocalEmails();
  }
} catch {
  $('account-startup-error').hidden = false;
} finally {
  document.documentElement.dataset.appReady = '';
  window.dispatchEvent(new Event('purchasepilot-ready'));
}

