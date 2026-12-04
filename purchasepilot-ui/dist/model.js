export const STORAGE_KEY = 'purchasepilot.receipts.v1';
export const CATEGORIES = ['Electronics', 'Clothing', 'Home', 'Groceries', 'Food', 'Health', 'Other'];
export const CATEGORY_COLORS = {
  Electronics: '#007e76',
  Clothing: '#7753a5',
  Home: '#2c6b9f',
  Groceries: '#508440',
  Food: '#b85038',
  Health: '#ad7619',
  Other: '#697585',
};
const customCategoryColors = ['#2c6b9f', '#7958a7', '#08796b', '#9f602b', '#9a4874', '#506934', '#526183'];

export function categoryColor(name) {
  if (Object.hasOwn(CATEGORY_COLORS, name)) return CATEGORY_COLORS[name];
  const hash = [...name].reduce((index, character) => (index * 31 + character.codePointAt(0)) % customCategoryColors.length, 0);
  return customCategoryColors[hash];
}

export function validCategoryName(name) {
  return typeof name === 'string' && name.length <= 40 &&
    /^[\p{L}\p{N}][\p{L}\p{M}\p{N} &+'’./()_-]*$/u.test(name) &&
    name === name.trim() && !/^(?:overall|constructor|prototype)$/i.test(name);
}

export function categoryLimitTotal(categories) {
  return Object.values(categories).reduce((total, limit) => total + limit, 0);
}

export function explicitBudgetLimit(budget) {
  return !Object.keys(budget.categories).length || budget.fixedOverall || budget.limit > categoryLimitTotal(budget.categories)
    ? budget.limit : null;
}
export const BUDGET_PERIODS = {
  daily: 'Daily',
  weekly: 'Weekly',
  monthly: 'Monthly',
  quarterly: '3 months',
  semiannual: '6 months',
  annual: '1 year',
  custom: 'Custom',
};
export const POLICY_DOCUMENT_LIMIT = 20 * 1024 * 1024;
export const RECEIPT_FILE_TYPES = {
  pdf: 'application/pdf', eml: 'message/rfc822',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', jpe: 'image/jpeg', jfif: 'image/jpeg',
  png: 'image/png', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', avif: 'image/avif',
};
export const RECEIPT_FILE_ACCEPT = Object.keys(RECEIPT_FILE_TYPES).map(extension => '.' + extension).join(',');
export const SCOUT_ATTACHMENT_LIMIT = 20 * 1024 * 1024;
export const SCOUT_MAX_ATTACHMENTS = 6;
export const SCOUT_FILE_ACCEPT = RECEIPT_FILE_ACCEPT + ',.txt,.md,.csv,.json';
export const DEFAULT_SETTINGS = Object.freeze({
  textSize: 'standard',
  contrast: 'standard',
  motion: 'system',
  startupView: 'overview',
  purchaseSort: 'added-newest',
  recentPurchaseCount: '5',
  strongFocus: false,
  defaultCategory: 'Other',
  scoutView: 'sidebar',
  expandReceiptDetails: false,
  autoCrop: true,
  countNewPurchases: true,
});

const settingChoices = {
  textSize: ['standard', 'large', 'extra-large'],
  contrast: ['standard', 'high'],
  motion: ['system', 'reduce'],
  startupView: ['overview', 'purchases', 'returns', 'refunds', 'warranties', 'policies', 'budgets'],
  purchaseSort: ['added-newest', 'added-oldest', 'purchased-newest', 'total-highest', 'total-lowest'],
  recentPurchaseCount: ['5', '10', '15'],
  scoutView: ['sidebar', 'fullscreen'],
};

export function isSettingsPatch(value, categories = CATEGORIES) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length > 0 &&
    Object.entries(value).every(([name, setting]) => Object.hasOwn(DEFAULT_SETTINGS, name) &&
      (name === 'defaultCategory' ? categories.includes(setting) :
        Object.hasOwn(settingChoices, name) ? settingChoices[name].includes(setting) : typeof setting === 'boolean'));
}

export function today() {
  return localDate(new Date());
}

export function localDate(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value + 'T12:00:00Z').toISOString().slice(0, 10) === value;
}

export function daysUntil(value) {
  return Math.round((Date.parse(value + 'T12:00:00Z') - Date.parse(today() + 'T12:00:00Z')) / 86400000);
}

export function offsetDate(days) {
  const date = new Date(today() + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function money(cents) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
}

export function dateLabel(value, year = false) {
  if (!value) return 'Not entered';
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' }).format(new Date(value + 'T12:00:00Z'));
}

export function centsFromInput(value) {
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return NaN;
  const [dollars, fraction = ''] = value.split('.');
  return Number(dollars) * 100 + Number(fraction.padEnd(2, '0'));
}

export function receiptReview(fields) {
  const review = {};
  if (typeof fields?.store === 'string' && fields.store.trim()) {
    review.store = fields.store.trim().replace(/\s+/g, ' ').slice(0, 80);
  }
  const cents = typeof fields?.amount === 'string' ? centsFromInput(fields.amount) : NaN;
  if (Number.isSafeInteger(cents) && cents > 0 && cents <= 999999999) review.cents = cents;
  if (typeof fields?.date === 'string' && validDate(fields.date)) review.date = fields.date;
  if (typeof fields?.item === 'string') review.item = fields.item.trim().slice(0, 120);
  return review;
}

export function needsPurchaseName(purchase) {
  const name = purchase.item?.trim();
  return !name || name === 'Scanned receipt' || name === `Receipt from ${purchase.store}`;
}

export function purchaseLabel(purchase) {
  return needsPurchaseName(purchase) ? purchase.category + ' purchase' : purchase.item.trim();
}

export function receiptDisplay(entry, purchase) {
  const review = entry.review || {};
  const store = purchase?.store || review.store;
  const cents = purchase?.cents ?? review.cents;
  const date = purchase?.date || review.date;
  const kind = entry.type === 'application/pdf' ? 'PDF receipt' : entry.type === 'message/rfc822' ? 'Receipt email' : 'Receipt photo';
  const details = [store, Number.isSafeInteger(cents) ? money(cents) : ''].filter(Boolean).join(' · ');
  const uploaded = new Date(entry.createdAt);
  const timing = date && validDate(date) ? 'Purchased ' + dateLabel(date, true) :
    Number.isFinite(uploaded.getTime()) ? 'Added ' + dateLabel(localDate(uploaded), true) : '';
  return { label: details || entry.name || kind, kind, timing, hasDetails: Boolean(details) };
}

export const PAYMENT_DETAILS_ERROR = 'Use a payment method name and at most the last four digits. Leave out security codes and expiration dates.';

export function validPaymentLabel(value) {
  const label = value.normalize('NFKC');
  return label.replace(/\P{N}/gu, '').length <= 4 &&
    !/\b(?:cvv2?|cvc2?|security code|expir(?:es|ation|y))\b|\b\d{1,2}\s*[/\-]\s*\d{2,4}\b/i.test(label);
}

export function validatePurchase(data, categories = CATEGORIES) {
  const cents = centsFromInput(data.amount || '');
  if (!data.item?.trim() || !data.store?.trim()) return 'Enter a store and an item description.';
  if (!Number.isSafeInteger(cents) || cents < 1 || cents > 999999999) return 'Enter a total between $0.01 and $9,999,999.99, with no more than two decimal places.';
  if (!validDate(data.date) || data.date > today()) return 'Enter a valid purchase date that is not in the future.';
  if (data.returnBy && (!validDate(data.returnBy) || data.returnBy < data.date)) return 'The return deadline must be on or after the purchase date.';
  if (data.warrantyEnd && (!validDate(data.warrantyEnd) || data.warrantyEnd < data.date)) return 'The warranty end date must be on or after the purchase date.';
  if (!categories.includes(data.category)) return 'Choose a category from the list.';
  if (data.payment && !validPaymentLabel(data.payment)) return PAYMENT_DETAILS_ERROR;
  return '';
}

export function isRecord(p) {
  return p && typeof p.id === 'string' && typeof p.item === 'string' && typeof p.store === 'string' && Number.isSafeInteger(p.cents) && p.cents > 0 && validDate(p.date) && validCategoryName(p.category) && (!p.returnBy || validDate(p.returnBy)) && (!p.warrantyEnd || validDate(p.warrantyEnd)) && typeof p.notes === 'string' && typeof p.payment === 'string' && typeof p.returned === 'boolean' &&
    (p.refundStatus === undefined || (p.returned && ['pending', 'received'].includes(p.refundStatus))) &&
    (p.countTowardsBudget === undefined || typeof p.countTowardsBudget === 'boolean') &&
    (p.excludedBudgetIds === undefined || (Array.isArray(p.excludedBudgetIds) &&
      p.excludedBudgetIds.every(id => typeof id === 'string' && (Object.hasOwn(BUDGET_PERIODS, id) || /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/.test(id))) &&
      new Set(p.excludedBudgetIds).size === p.excludedBudgetIds.length)) &&
    (p.purchaseDateSource === undefined || ['email-received', 'email-sent'].includes(p.purchaseDateSource)) &&
    (p.receiptFileType === undefined || (p.receiptFileType === 'application/pdf' && typeof p.receiptImageId === 'string')) &&
    (p.addedAt === undefined || (typeof p.addedAt === 'string' &&
      Number.isFinite(Date.parse(p.addedAt)) && new Date(p.addedAt).toISOString() === p.addedAt)) &&
    (p.policyDocumentIds === undefined || (Array.isArray(p.policyDocumentIds) &&
      p.policyDocumentIds.every(id => typeof id === 'string' && id.length > 0) &&
      new Set(p.policyDocumentIds).size === p.policyDocumentIds.length));
}


