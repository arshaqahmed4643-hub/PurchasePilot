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

export function validatePurchase(data) {
  const cents = centsFromInput(data.amount || '');
  if (!data.item?.trim() || !data.store?.trim()) return 'Enter a store and an item description.';
  if (!Number.isSafeInteger(cents) || cents < 1 || cents > 999999999) return 'Enter a total between $0.01 and $9,999,999.99, with no more than two decimal places.';
  if (!validDate(data.date) || data.date > today()) return 'Enter a valid purchase date that is not in the future.';
  if (data.returnBy && (!validDate(data.returnBy) || data.returnBy < data.date)) return 'The return deadline must be on or after the purchase date.';
  if (data.warrantyEnd && (!validDate(data.warrantyEnd) || data.warrantyEnd < data.date)) return 'The warranty end date must be on or after the purchase date.';
  if (!CATEGORIES.includes(data.category)) return 'Choose a category from the list.';
  return '';
}

export function isRecord(p) {
  return p && typeof p.id === 'string' && typeof p.item === 'string' && typeof p.store === 'string' && Number.isSafeInteger(p.cents) && p.cents > 0 && validDate(p.date) && CATEGORIES.includes(p.category) && (!p.returnBy || validDate(p.returnBy)) && (!p.warrantyEnd || validDate(p.warrantyEnd)) && typeof p.notes === 'string' && typeof p.payment === 'string' && typeof p.returned === 'boolean' &&
    (p.refundStatus === undefined || (p.returned && ['pending', 'received'].includes(p.refundStatus))) &&
    (p.countTowardsBudget === undefined || typeof p.countTowardsBudget === 'boolean') &&
    (p.addedAt === undefined || (typeof p.addedAt === 'string' &&
      Number.isFinite(Date.parse(p.addedAt)) && new Date(p.addedAt).toISOString() === p.addedAt)) &&
    (p.policyDocumentIds === undefined || (Array.isArray(p.policyDocumentIds) &&
      p.policyDocumentIds.every(id => typeof id === 'string' && id.length > 0) &&
      new Set(p.policyDocumentIds).size === p.policyDocumentIds.length));
}


