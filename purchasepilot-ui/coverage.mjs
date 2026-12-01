import { emailHtmlText, emailPdfTexts, parseEmail, pdfText } from './email.mjs';
import { ApiError, bodyBytes, json } from './api.mjs';
import { POLICY_DOCUMENT_LIMIT, validDate } from './dist/model.js';
import { leadingDate } from './dist/receipt-date.js';

const providerLabels = /^(?:coverage provider|provider|plan administrator|administered by|underwritten by)\b/i;
const planLabels = /^(?:coverage plan|protection plan|plan name|coverage name|plan)\b(?!\s+(?:number|id|#))/i;
const productLabels = /^(?:covered (?:product|item|device)|protected (?:product|item|device)|product name|device model)\b/i;
const startLabels = /^(?:(?:coverage|protection|plan|warranty)\s+(?:start(?:s| date)?|begin(?:s)?|effective date)|effective(?: date)?|start date)\b/i;
const endLabels = /^(?:(?:coverage|protection|plan|warranty)\s+(?:end(?:s| date)?|expir(?:es|ation(?: date)?|y(?: date)?))|expir(?:es|ation(?: date)?|y(?: date)?)|end date|valid (?:through|until))\b/i;
const planNumberLabels = /^(?:plan|policy|contract|agreement|certificate)\s*(?:number\b|no\.(?=\s|\d)|id\b|#)/i;
const originalOrderLabels = /\b(?:original|device|product)\s+order\s*(?:number\b|no\.(?=\s|\d)|id\b|#)/i;
const orderLabels = /(?:^|\b)(?:(?:original|device|product)\s+)?order\s*(?:number\b|no\.(?=\s|\d)|id\b|#)/i;

function valuesFor(parts, label) {
  const values = [];
  for (const part of parts) {
    const lines = part.slice(0, 150000).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    for (const [index, line] of lines.entries()) {
      const match = line.match(label);
      if (!match) continue;
      const remaining = line.slice(match.index + match[0].length).replace(/^[\s:|=–—#-]+/, '');
      const value = remaining || lines[index + 1];
      if (value) values.push(value);
    }
  }
  return values;
}

function firstValue(parts, label) {
  return valuesFor(parts, label).find(value => value.length <= 160 && !/^[^:]{1,35}:\s/.test(value));
}

function singleDate(parts, label) {
  const dates = new Set(valuesFor(parts, label).map(value => leadingDate(value.replace(/^on\s+/i, ''))).filter(Boolean));
  if (dates.size === 1) return dates.values().next().value;
}

function references(parts, label) {
  return [...new Set(valuesFor(parts, label).map(value => value.match(/^[A-Z\d][A-Z\d-]{3,74}\b/i)?.[0])
    .filter(value => value && /\d/.test(value)).map(value => value.toUpperCase()))];
}

export function coverageFields(parts, sender = '', subject = '') {
  const knownProvider = [subject, ...parts.map(part => part.slice(0, 8000))].join('\n')
    .match(/\b(Asurion|AppleCare(?:\+)?|Geek Squad|Lenovo|Allstate Protection Plans|SquareTrade)\b/i)?.[0];
  const planNumber = references(parts, planNumberLabels);
  const originalOrder = references(parts, originalOrderLabels);
  const orderNumber = originalOrder.length ? originalOrder : references(parts, orderLabels);
  const planTitle = parts.flatMap(part => part.slice(0, 1000).split(/\r?\n/).slice(0, 8))
    .map(line => line.trim()).find(line => line.length <= 120 && /\b(?:protection plan|service plan|extended warranty)\b/i.test(line));
  const starts = singleDate(parts, startLabels);
  let ends = singleDate(parts, endLabels);
  if (starts && ends && ends < starts) ends = undefined;
  return {
    provider: (firstValue(parts, providerLabels) || knownProvider || sender).slice(0, 160),
    plan: (firstValue(parts, planLabels) || subject || planTitle || '').slice(0, 160),
    product: firstValue(parts, productLabels),
    starts, ends,
    planNumber: planNumber.length === 1 ? planNumber[0] : undefined,
    orderNumber: orderNumber.length === 1 ? orderNumber[0] : undefined,
  };
}

async function suggestPurchase(fields, storage) {
  const purchases = JSON.parse(storage.getPurchases().records);
  if (fields.orderNumber) {
    const matches = [];
    const sourceIds = new Map();
    for (const purchase of purchases) {
      if (!purchase.receiptEmailId) continue;
      if (!sourceIds.has(purchase.receiptEmailId)) {
        if (sourceIds.size >= 25) break;
        const source = storage.getImage(purchase.receiptEmailId);
        const mail = source?.type === 'message/rfc822' && await parseEmail(source.content).catch(() => null);
        sourceIds.set(purchase.receiptEmailId, mail ? references([mail.subject || '', mail.text || '', emailHtmlText(mail)], orderLabels) : []);
      }
      if (sourceIds.get(purchase.receiptEmailId).includes(fields.orderNumber)) matches.push(purchase);
    }
    if (matches.length === 1) return matches[0].id;
    if (matches.length > 1) return;
  }
  const normalize = value => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const product = normalize(fields.product || '');
  if (product.length < 6) return;
  const matches = purchases.filter(purchase => {
    const item = normalize(purchase.item);
    return item === product || (item.length >= 6 &&
      ((' ' + item + ' ').includes(' ' + product + ' ') || (' ' + product + ' ').includes(' ' + item + ' ')));
  });
  if (matches.length === 1) return matches[0].id;
}

async function uploadedFile(form) {
  const file = form.get('file');
  if (!(file instanceof Blob) || !file.name || file.name.length > 255 || /[\u0000-\u001f\u007f]/u.test(file.name)) {
    throw new ApiError(400, 'Choose a coverage confirmation file.');
  }
  if (file.size > POLICY_DOCUMENT_LIMIT) throw new ApiError(413, 'Coverage files can be up to 20 MiB.');
  const bytes = Buffer.from(await file.arrayBuffer());
  if (/\.pdf$/i.test(file.name) && bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    return { name: file.name, bytes, type: 'application/pdf' };
  }
  if (/\.eml$/i.test(file.name)) {
    const mail = await parseEmail(bytes).catch(() => null);
    if (mail) return { name: file.name, bytes, type: 'message/rfc822', mail };
  }
  throw new ApiError(400, 'Choose a valid PDF or an original email saved as .eml.');
}

function checkedDetails(value, storage) {
  let input;
  try { input = JSON.parse(value); } catch { throw new ApiError(400, 'Invalid coverage details.'); }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ApiError(400, 'Invalid coverage details.');
  const details = {};
  const limits = { provider: 160, plan: 160, product: 160, starts: 10, ends: 10, planNumber: 100, orderNumber: 100, purchaseId: 250 };
  for (const [field, limit] of Object.entries(limits)) {
    const text = input[field] ?? '';
    if (typeof text !== 'string' || text.length > limit) throw new ApiError(400, 'A coverage field is too long or invalid.');
    details[field] = text.trim();
  }
  if (!details.plan) throw new ApiError(400, 'Enter a plan name.');
  if ((details.starts && !validDate(details.starts)) || (details.ends && !validDate(details.ends)) ||
      (details.starts && details.ends && details.ends < details.starts)) {
    throw new ApiError(400, 'Enter valid coverage dates. The end date must be on or after the start date.');
  }
  if (details.purchaseId && !JSON.parse(storage.getPurchases().records).some(purchase => purchase.id === details.purchaseId)) {
    throw new ApiError(400, 'That purchase could not be found. Choose another or save without a link.');
  }
  return details;
}

export async function handleCoverage(req, res, storage, path) {
  if (path === '/api/coverage' && req.method === 'GET') {
    json(res, 200, storage.listCoverage());
    return;
  }
  if (req.method === 'POST' && ['/api/coverage', '/api/coverage/scan'].includes(path)) {
    const type = req.headers['content-type'] || '';
    if (!/^multipart\/form-data\s*;/i.test(type)) throw new ApiError(415, 'Upload the original confirmation file.');
    const bytes = await bodyBytes(req, POLICY_DOCUMENT_LIMIT + 64 * 1024);
    const form = await new Response(bytes, { headers: { 'Content-Type': type } }).formData().catch(() => null);
    if (!form) throw new ApiError(400, 'Could not read the upload.');
    const file = await uploadedFile(form);
    if (path === '/api/coverage/scan') {
      const mail = file.mail;
      const parts = mail ? [mail.text || '', emailHtmlText(mail), ...await emailPdfTexts(mail)] :
        [await pdfText(file.bytes).catch(() => '')];
      const fields = coverageFields(parts, mail?.from?.name || mail?.from?.address, mail?.subject);
      const suggestedPurchaseId = await suggestPurchase(fields, storage);
      const excerpts = [...new Set(parts.filter(Boolean))].join('\n\n').slice(0, 9000);
      json(res, 200, { ...fields, suggestedPurchaseId, excerpts });
      return;
    }
    json(res, 201, storage.addCoverage(checkedDetails(form.get('details'), storage), file.name, file.type, file.bytes));
    return;
  }
  const route = /^\/api\/coverage\/([\da-f-]{36})(\/file)?$/u.exec(path);
  if (route?.[2] && req.method === 'GET') {
    const file = storage.getCoverageFile(route[1]);
    if (file) {
      const filename = encodeURIComponent(file.name).replace(/['()*]/g, character => '%' + character.charCodeAt(0).toString(16));
      res.writeHead(200, {
        'Content-Type': file.type,
        'Content-Length': file.content.length,
        'Content-Disposition': "attachment; filename*=UTF-8''" + filename,
      }).end(file.content);
      return;
    }
  } else if (route && !route[2] && req.method === 'PUT') {
    const details = checkedDetails((await bodyBytes(req, 8192)).toString('utf8'), storage);
    const saved = storage.updateCoverage(route[1], details);
    if (saved) {
      json(res, 200, saved);
      return;
    }
  }
  throw new ApiError(404, 'Coverage record not found.');
}
