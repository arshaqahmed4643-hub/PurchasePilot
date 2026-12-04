import { emailHtmlText, emailPdfTexts, parseEmail, pdfText } from './email.mjs';
import { ApiError, bodyBytes, json } from './api.mjs';
import { POLICY_DOCUMENT_LIMIT, validDate } from './dist/model.js';
import { coverageTerm, expirationFromTerm, explicitPurchaseDate, leadingDate } from './dist/receipt-date.js';

const providerLabels = /^(?:coverage provider|provider|plan administrator|administered by|underwritten by)\b/i;
const planLabels = /^(?:coverage plan|protection plan|plan name|coverage name|plan)\b(?!\s+(?:number|id|price|cost|terms|purchase|#))/i;
const productLabels = /^(?:covered (?:product|item|device)|protected (?:product|item|device)|product name|device model)\b/i;
const startLabels = /^(?:(?:coverage|protection|plan|warranty)\s+(?:start(?:s| date)?|begin(?:s)?|effective date)|effective(?: date)?|start date)\b/i;
const endLabels = /^(?:(?:coverage|protection|plan|warranty)\s+(?:end(?:s| date)?|expir(?:es|ation(?: date)?|y(?: date)?)|valid (?:through|until))|expir(?:es|ation(?: date)?|y(?: date)?)|end date|valid (?:through|until))\b/i;
const planNumberLabels = /^(?:plan|policy|contract|agreement|certificate)\s*(?:number\b|no\.(?=\s|\d)|id\b|#)/i;
const originalOrderLabels = /\b(?:original|device|product)\s+order\s*(?:number\b|no\.(?=\s|\d)|id\b|#)/i;
const orderLabels = /(?:^|\b)(?:(?:original|device|product)\s+)?order\s*(?:number\b|no\.(?=\s|\d)|id\b|#)/i;
const coverageTitlePattern = /\b(?:protection plan|service plan|extended warranty|applecare\b)/i;

function coverageLines(text) {
  return text.slice(0, 150000).split(/\r?\n/).map(line => line.replace(/^(?:[ \t]*>[ \t]?)+/, '').trim()).filter(Boolean);
}

function valuesFor(parts, label) {
  const values = [];
  for (const part of parts) {
    const lines = coverageLines(part);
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

function labeledDates(parts, label) {
  return new Set(valuesFor(parts, label).map(value => leadingDate(value.replace(/^on\s+/i, ''))).filter(Boolean));
}

function singleDate(dates) {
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
  const headings = parts.flatMap(part => coverageLines(part.slice(0, 12000)).slice(0, 90))
    .filter(line => line.length <= 160 && coverageTitlePattern.test(line) && !/^(?:from|to|date|subject|reply-to):/i.test(line));
  const planTitle = headings.find(line => coverageTerm(line)) || firstValue(parts, planLabels);
  const plan = (planTitle || subject.replace(/^\s*(?:fwd?|re)\s*:\s*/i, '') || headings[0] || '')
    .replace(/\s+\(\$[\d.,]+\s*(?:[-–—]|to)\s*\$[\d.,]+\)\s*$/i, '');
  const term = (coverageTerm(plan) || coverageTerm(valuesFor(parts, /^(?:coverage|plan|warranty)\s+(?:term|period|duration)\b/i)[0]))?.label;
  const starts = singleDate(labeledDates(parts, startLabels));
  const purchased = explicitPurchaseDate(...parts.map(part => coverageLines(part).join('\n')));
  const endDates = labeledDates(parts, endLabels);
  const explicitEnd = singleDate(endDates);
  const endConflict = endDates.size > 1 || Boolean(starts && explicitEnd && explicitEnd < starts);
  const estimate = !endDates.size && expirationFromTerm({ starts, purchased, term });
  return {
    provider: (firstValue(parts, providerLabels) || knownProvider || sender).slice(0, 160),
    plan: plan.slice(0, 160),
    product: firstValue(parts, productLabels),
    starts, purchased, term,
    ends: endConflict ? undefined : explicitEnd || estimate?.ends,
    endEstimated: Boolean(estimate), endConflict,
    planNumber: planNumber.length === 1 ? planNumber[0] : undefined,
    orderNumber: orderNumber.length === 1 ? orderNumber[0] : undefined,
  };
}

export function detectedCoverage(parts, sender, subject) {
  const fields = coverageFields(parts, sender, subject);
  const structuredEvidence = fields.planNumber || fields.starts || (fields.ends && !fields.endEstimated) ||
    parts.some(part => /(?:^|\n)\s*(?:>\s*)*(?:protection\s+)?plan\s+price\s*:/im.test(part));
  if (structuredEvidence && coverageTitlePattern.test(fields.plan)) return fields;
}

async function suggestPurchase(fields, storage) {
  const purchases = JSON.parse(storage.getPurchases().records);
  if (fields.orderNumber) {
    const matches = [];
    const sourceIds = new Map();
    for (const purchase of purchases) {
      const id = purchase.receiptEmailId || (purchase.receiptFileType === 'application/pdf' && purchase.receiptImageId);
      if (!id) continue;
      if (!sourceIds.has(id)) {
        if (sourceIds.size >= 25) break;
        const source = storage.getImage(id);
        const mail = source?.type === 'message/rfc822' && await parseEmail(source.content).catch(() => null);
        const parts = mail ? [mail.subject || '', mail.text || '', emailHtmlText(mail)] :
          source?.type === 'application/pdf' ? [await pdfText(source.content).catch(() => '')] : [];
        sourceIds.set(id, references(parts, orderLabels));
      }
      if (sourceIds.get(id).includes(fields.orderNumber)) matches.push(purchase);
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
  const limits = { provider: 160, plan: 160, product: 160, term: 40, starts: 10, purchased: 10, ends: 10,
    planNumber: 100, orderNumber: 100, purchaseId: 250 };
  for (const [field, limit] of Object.entries(limits)) {
    const text = input[field] ?? '';
    if (typeof text !== 'string' || text.length > limit) throw new ApiError(400, 'A coverage field is too long or invalid.');
    details[field] = text.trim();
  }
  if (!details.plan) throw new ApiError(400, 'Enter a plan name.');
  const purchase = details.purchaseId && JSON.parse(storage.getPurchases().records).find(purchase => purchase.id === details.purchaseId);
  if (details.purchaseId && !purchase) throw new ApiError(400, 'That purchase could not be found. Choose another or save without a link.');
  if (details.purchased && !validDate(details.purchased)) throw new ApiError(400, 'Enter a valid plan purchase date.');
  const previousBase = typeof input.endBase === 'string' ? input.endBase : '';
  const estimate = input.endEstimated === true && expirationFromTerm(details, purchase?.date, previousBase);
  if (input.endEstimated === true) details.ends = estimate?.ends || '';
  details.endEstimated = Boolean(estimate);
  details.endBase = estimate?.base || '';
  if ((details.starts && !validDate(details.starts)) || (details.ends && !validDate(details.ends)) ||
      (details.starts && details.ends && details.ends < details.starts)) {
    throw new ApiError(400, 'Enter valid coverage dates. The end date must be on or after the start date.');
  }
  return details;
}

async function scanCoverage(file, storage, detect = false, receiptId) {
  const mail = file.mail || (file.type === 'message/rfc822' && await parseEmail(file.bytes));
  const parts = mail ? [mail.text || '', emailHtmlText(mail), ...await emailPdfTexts(mail)] :
    [await pdfText(file.bytes).catch(() => '')];
  const parse = detect ? detectedCoverage : coverageFields;
  const fields = parse(parts, mail?.from?.name || mail?.from?.address, mail?.subject);
  if (!fields) throw new ApiError(422, 'This file did not contain a recognizable protection plan.');
  if (receiptId && !fields.purchased) {
    const paidReceipt = JSON.parse(storage.getPurchases().records).find(purchase =>
      purchase.receiptEmailId === receiptId || purchase.receiptImageId === receiptId);
    if (paidReceipt) fields.purchased = paidReceipt.date;
  }
  const suggestedPurchaseId = await suggestPurchase(fields, storage);
  const excerpts = [...new Set(parts.filter(Boolean))].join('\n\n').slice(0, 9000);
  return { ...fields, suggestedPurchaseId, excerpts };
}

export async function handleCoverage(req, res, storage, path) {
  if (path === '/api/coverage' && req.method === 'GET') {
    json(res, 200, storage.listCoverage());
    return;
  }
  const source = /^\/api\/coverage\/receipt\/([\da-f-]{36})$/u.exec(path);
  if (source && ['GET', 'POST'].includes(req.method)) {
    const id = source[1];
    const existing = storage.getCoverageForReceipt(id);
    if (existing) {
      json(res, 200, req.method === 'GET' ? { existing } : existing);
      return;
    }
    const file = storage.getImage(id);
    if (!file || !['application/pdf', 'message/rfc822'].includes(file.type)) {
      throw new ApiError(404, 'The original confirmation could not be found.');
    }
    if (req.method === 'GET') json(res, 200, await scanCoverage({ ...file, bytes: file.content }, storage, true, id));
    else {
      const details = checkedDetails((await bodyBytes(req, 8192)).toString('utf8'), storage);
      json(res, 201, storage.addCoverage({ ...details, sourceReceiptId: id }, file.name, file.type, file.content));
    }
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
      json(res, 200, await scanCoverage(file, storage));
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
