import { randomUUID } from 'node:crypto';
import { BUDGET_PERIODS, CATEGORIES, categoryLimitTotal, DEFAULT_SETTINGS, explicitBudgetLimit, isRecord, isSettingsPatch, money, needsPurchaseName, PAYMENT_DETAILS_ERROR, POLICY_DOCUMENT_LIMIT, receiptReview, SCOUT_ATTACHMENT_LIMIT, today, validCategoryName, validDate, validPaymentLabel } from './dist/model.js';
import { parseEmail, pdfText, readEmail } from './email.mjs';
import { refundEvent } from './refunds.mjs';
import { summarizeRefund } from './dist/refund-model.js';
import { receiptFields } from './dist/receipt-ocr.js';
import { detectedCoverage, handleCoverage } from './coverage.mjs';
import { interpretAssistantPrompt, transcribeAssistantAudio } from './assistant.mjs';
import { forwardScoutRequest, scoutServiceUrl } from './scout-proxy.mjs';
import { cardIssuer, cardProduct } from './dist/card-benefits-data.js';

const imageLimit = 12 * 1024 * 1024;
const recordLimit = 8 * 1024 * 1024;
const accountCategories = storage => [...CATEGORIES, ...(storage.listCustomCategories?.() || [])];
const validBudgetLimit = (amount, minimum) => Number.isSafeInteger(amount) && amount >= minimum && amount <= 999999999;
const imageSignatures = {
  'image/jpeg': bytes => bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
  'image/png': bytes => bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')),
  'image/webp': bytes => bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP',
  'image/gif': bytes => ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6)),
  'image/bmp': bytes => bytes.length >= 26 && bytes.toString('ascii', 0, 2) === 'BM',
  'image/avif': bytes => {
    if (bytes.length < 16 || bytes.toString('ascii', 4, 8) !== 'ftyp') return false;
    const end = Math.min(bytes.readUInt32BE(0), bytes.length, 128);
    if (end < 16) return false;
    for (let offset = 8; offset + 4 <= end; offset += 4) {
      if (offset !== 12 && ['avif', 'avis'].includes(bytes.toString('ascii', offset, offset + 4))) return true;
    }
    return false;
  },
};

async function pdfReceiptFields(bytes) {
  const text = await pdfText(bytes).catch(() => '');
  if (!text.trim()) return {};
  const fields = receiptFields(text);
  return { ...fields, coverage: detectedCoverage([text], fields.store) };
}

export async function emailReceiptFields(bytes, mail) {
  const fields = await readEmail(bytes, mail);
  return { ...fields, coverage: detectedCoverage([fields.preview], fields.store, fields.item) };
}

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function json(res, status, body, headers) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers }).end(JSON.stringify(body));
}

export async function bodyBytes(req, limit) {
  const chunks = [];
  let length = 0;
  if (Number(req.headers['content-length']) > limit) {
    req.resume();
    throw new ApiError(413, 'This file or request is too large.');
  }
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) {
      req.resume();
      throw new ApiError(413, 'This file or request is too large.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

function purchaseSummary(record) {
  return { ...record, payment: '', notes: '' };
}

async function purchases(req, res, storage, { summaries, verified, libraryVerified } = {}) {
  if (req.method === 'GET') {
    const { records, etag } = storage.getPurchases();
    const saved = JSON.parse(records);
    if (!summaries && !saved.some(record => record.receiptImageId &&
        (!record.addedAt || (record.receiptFileType === 'application/pdf' && needsPurchaseName(record))))) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ETag: etag }).end(records);
      return;
    }
    const uploaded = new Map(storage.listImages().map(image => [image.id, image]));
    const results = [];
    for (const record of saved) {
      const source = uploaded.get(record.receiptImageId);
      const purchase = { ...record };
      if (source && !purchase.addedAt) purchase.addedAt = source.createdAt;
      if (source?.type === 'application/pdf' && needsPurchaseName(record)) {
        if (source.review?.item === undefined) {
          const file = storage.getImage(source.id);
          if (file) {
            const fields = await pdfReceiptFields(file.content);
            source.review = storage.updateImageReview(source.id, { item: fields.item || '' });
          }
        }
        if (source.review?.item) purchase.item = source.review.item;
      }
      results.push(summaries ? purchaseSummary(purchase) : purchase);
    }
    json(res, 200, results, { ETag: etag });
    return;
  }
  if (req.method !== 'PUT') {
    json(res, 405, { error: 'Method not allowed.' }, { Allow: 'GET, PUT' });
    return;
  }
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new ApiError(415, 'Send purchases as JSON.');
  }
  const body = await bodyBytes(req, recordLimit);
  let records;
  try {
    records = JSON.parse(body.toString('utf8'));
  } catch {
    throw new ApiError(400, 'Invalid JSON.');
  }
  if (!Array.isArray(records) || !records.every(record => record && typeof record === 'object')) {
    throw new ApiError(400, 'Invalid purchase records.');
  }
  const stored = storage.getPurchases();
  const ifMatch = req.headers['if-match'];
  if (ifMatch && ifMatch !== '*' && !ifMatch.split(',').map(value => value.trim()).includes(stored.etag)) {
    json(res, 412, { error: 'Purchases have changed. Reload and retry.' }, { ETag: stored.etag });
    return;
  }
  const previous = new Map(JSON.parse(stored.records).map(record => [record.id, record]));
  records = records.map(record => {
    const saved = previous.get(record.id);
    if (!saved) return record;
    const { payment = saved.payment, notes = saved.notes } = record;
    if (summaries && !verified() && (payment !== saved.payment || notes !== saved.notes)) {
      throw new ApiError(403, 'Verify your identity to update private purchase details.');
    }
    return { ...record, payment, notes };
  });
  const incomingIds = new Set(records.map(record => record.id));
  if (!records.every(record => isRecord(record) &&
      (record.receiptImageId === undefined || typeof record.receiptImageId === 'string')) ||
      incomingIds.size !== records.length) {
    throw new ApiError(400, 'Invalid purchase records.');
  }
  const categories = new Set(accountCategories(storage));
  if (records.some(record => !categories.has(record.category))) throw new ApiError(400, 'Choose a saved purchase category.');
  if (records.some(({ id, payment }) => payment !== previous.get(id)?.payment && !validPaymentLabel(payment))) {
    throw new ApiError(400, PAYMENT_DETAILS_ERROR);
  }
  if (summaries && !libraryVerified() && Array.from(previous.keys()).some(id => !incomingIds.has(id))) {
    throw new ApiError(403, 'Verify your identity to delete purchases or their receipts.');
  }
  if (records.some(record => record.policyDocumentIds?.length)) {
    const documentIds = new Set(storage.listPolicyDocuments().map(document => document.id));
    if (records.some(record => record.policyDocumentIds?.some(id => !documentIds.has(id)))) {
      throw new ApiError(400, 'A linked policy document could not be found.');
    }
  }
  const result = storage.savePurchases(JSON.stringify(records), stored.etag);
  if (result.missingReceipt) throw new ApiError(409, 'A linked receipt was removed. Upload it again before saving.');
  if (result.conflict) {
    json(res, 412, { error: 'Purchases have changed. Reload and retry.' }, { ETag: result.etag });
    return;
  }
  json(res, 200, summaries ? records.map(purchaseSummary) : records, { ETag: result.etag });
}

async function receipts(req, res, storage, refundOnly = false) {
  if (req.method === 'GET') {
    json(res, 200, storage.listImages());
    return;
  }
  if (req.method !== 'POST') {
    json(res, 405, { error: 'Method not allowed.' }, { Allow: 'GET, POST' });
    return;
  }
  const type = req.headers['content-type']?.toLowerCase();
  if (refundOnly && type !== 'message/rfc822') throw new ApiError(415, 'Choose an original .eml email.');
  if (!['application/pdf', 'message/rfc822'].includes(type) && !Object.hasOwn(imageSignatures, type)) {
    throw new ApiError(415, 'Choose a receipt PDF, image (JPG, PNG, WebP, GIF, BMP, or AVIF), or .eml file.');
  }
  let name;
  try {
    name = decodeURIComponent(req.headers['x-receipt-name'] || 'receipt').trim();
  } catch {
    throw new ApiError(400, 'Invalid receipt filename.');
  }
  if (!name || name.length > 255 || /[\u0000-\u001f\u007f]/u.test(name)) {
    throw new ApiError(400, 'Invalid receipt filename.');
  }
  const image = await bodyBytes(req, type === 'application/pdf' ? POLICY_DOCUMENT_LIMIT : imageLimit);
  let emailFields;
  let pdfFields;
  if (type === 'message/rfc822') {
    let mail, event;
    try {
      mail = await parseEmail(image);
      event = refundEvent(mail, image);
      if (!event && !refundOnly) emailFields = await emailReceiptFields(image, mail);
    }
    catch { throw new ApiError(400, 'Could not read this email. Export the original message as an .eml file.'); }
    if (event) {
      const refund = storage.importRefund(event);
      json(res, refund.added ? 201 : 200, { refundId: refund.id, added: refund.added });
      return;
    }
    if (refundOnly) throw new ApiError(422, 'No refund request or update was found in this email.');
  } else if (type === 'application/pdf') {
    if (image.toString('ascii', 0, 5) !== '%PDF-') throw new ApiError(400, 'This file does not have a PDF header.');
    pdfFields = await pdfReceiptFields(image);
  } else if (!imageSignatures[type](image)) {
    throw new ApiError(400, 'The file does not match the selected image format.');
  }
  const review = emailFields ? receiptReview(emailFields) :
    pdfFields ? receiptReview({ ...pdfFields, item: pdfFields.item || '' }) : null;
  json(res, 201, { ...storage.addImage(name, type, image, review), emailFields, pdfFields });
}

async function receiptStatuses(storage, privacy) {
  const entries = storage.listImages();
  const linked = new Set(JSON.parse(storage.getPurchases().records)
    .flatMap(purchase => [purchase.receiptImageId, purchase.receiptEmailId]));
  for (const plan of storage.listCoverage()) if (plan.sourceReceiptId) linked.add(plan.sourceReceiptId);
  const dismissed = new Set(storage.listDismissedAttention());
  // Older uploads have no saved summary. Fill a few on each refresh without rescanning images.
  const missing = entries.filter(entry => entry.review === null && !linked.has(entry.id) &&
    !dismissed.has('receipt:' + entry.id) && ['application/pdf', 'message/rfc822'].includes(entry.type)).slice(0, 8);
  for (const entry of missing) {
    const file = storage.getImage(entry.id);
    if (!file) continue;
    const read = entry.type === 'application/pdf' ? pdfReceiptFields : emailReceiptFields;
    const fields = await read(file.content).catch(() => ({}));
    const review = receiptReview(entry.type === 'application/pdf' ? { ...fields, item: fields.item || '' } : fields);
    if (storage.cacheImageReview(entry.id, review)) entry.review = review;
  }
  return privacy?.summaries ? entries.map(({ id, type, createdAt, review }) => ({ id, type, createdAt, review })) : entries;
}

async function policyDocuments(req, res, storage) {
  if (req.method === 'GET') {
    json(res, 200, storage.listPolicyDocuments());
    return;
  }
  if (req.method !== 'POST') {
    json(res, 405, { error: 'Method not allowed.' }, { Allow: 'GET, POST' });
    return;
  }
  if (req.headers['content-type'] !== 'application/pdf') {
    throw new ApiError(415, 'Choose a PDF document.');
  }
  let name;
  try {
    name = decodeURIComponent(req.headers['x-policy-name'] || '').trim();
  } catch {
    throw new ApiError(400, 'Invalid policy filename.');
  }
  if (!name || name.length > 255 || /[\u0000-\u001f\u007f/\\]/u.test(name)) {
    throw new ApiError(400, 'Invalid policy filename.');
  }
  const document = await bodyBytes(req, POLICY_DOCUMENT_LIMIT);
  if (!document.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    throw new ApiError(400, 'This file does not have a PDF header.');
  }
  json(res, 201, storage.addPolicyDocument(name, document));
}

function cardProfile(input) {
  const fields = ['issuer', 'issuerName', 'product', 'name', 'last4'];
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(field => !fields.includes(field))) {
    throw new ApiError(400, 'Enter only the issuer, card product name, and optional last four digits.');
  }
  const last4 = input.last4 === '' || input.last4 === undefined ? null : input.last4;
  if (last4 !== null && (typeof last4 !== 'string' || !/^[0-9]{4}$/.test(last4))) {
    throw new ApiError(400, 'Enter exactly four digits or leave the field blank.');
  }
  function nameFrom(value) {
    const name = typeof value === 'string' ? value.normalize('NFKC').trim().replace(/\s+/g, ' ') : '';
    if (!/^[\p{L}\p{M}\p{N} &+'’.(),®™/–-]{1,80}$/u.test(name) ||
        !/\p{L}/u.test(name) || name.replace(/\P{N}/gu, '').length > 6 ||
        /\b(?:cvv2?|cvc2?|security code|expires?|expiration)\b/i.test(name)) {
      throw new ApiError(400, 'Enter the issuer or product name without card details.');
    }
    return name;
  }
  const issuer = typeof input.issuer === 'string' && cardIssuer(input.issuer);
  if (!issuer && input.issuer !== 'other') throw new ApiError(400, 'Choose a card issuer.');
  const issuerName = issuer?.name || nameFrom(input.issuerName);
  if (input.product != null) {
    const product = typeof input.product === 'string' && cardProduct(input.issuer, input.product);
    if (!product) throw new ApiError(400, 'Choose a card product for this issuer.');
    return { issuer: input.issuer, issuerName, product: input.product, name: product.name, last4 };
  }
  const name = nameFrom(input.name);
  const match = issuer && Object.entries(issuer.products).find(([, product]) => product.name.toLowerCase() === name.toLowerCase());
  return { issuer: input.issuer, issuerName, product: match ? match[0] : null, name: match ? match[1].name : name, last4 };
}

export async function handleApi(req, res, storage, path, privacy, { allowScoutProxy = true } = {}) {
  try {
    if (path === '/api/refunds') {
      if (req.method === 'GET') json(res, 200, storage.listRefunds().map(summarizeRefund));
      else if (req.method === 'POST') await receipts(req, res, storage, true);
      else json(res, 405, { error: 'Method not allowed.' }, { Allow: 'GET, POST' });
      return;
    }
    const refundId = /^\/api\/refunds\/([\da-f-]{36})$/u.exec(path)?.[1];
    if (refundId && req.method === 'PATCH') {
      const bytes = await bodyBytes(req, 4096);
      let changes;
      try { changes = JSON.parse(bytes.toString('utf8')); }
      catch { throw new ApiError(400, 'Invalid refund update.'); }
      const pastDates = ['requestedOn', 'initiatedOn', 'receivedOn'];
      const expectedDates = ['expectedFrom', 'expectedBy'];
      const textFields = { merchant: 80, item: 120 };
      if (!changes || typeof changes !== 'object' || Array.isArray(changes) || !Object.keys(changes).length ||
          Object.keys(changes).some(key => !['purchaseId', 'cents', ...pastDates, ...expectedDates, ...Object.keys(textFields)].includes(key)) ||
          (Object.hasOwn(changes, 'purchaseId') && changes.purchaseId !== null &&
            !JSON.parse(storage.getPurchases().records).some(purchase => purchase.id === changes.purchaseId)) ||
          [...pastDates, ...expectedDates].some(key => Object.hasOwn(changes, key) && changes[key] !== null &&
            (!validDate(changes[key]) || (pastDates.includes(key) && changes[key] > today()))) ||
          Object.entries(textFields).some(([key, max]) => Object.hasOwn(changes, key) && changes[key] !== null &&
            (typeof changes[key] !== 'string' || changes[key].length > max || !changes[key].trim() || /[\p{Cc}]/u.test(changes[key]))) ||
          (Object.hasOwn(changes, 'cents') && changes.cents !== null &&
            (!Number.isSafeInteger(changes.cents) || changes.cents < 1 || changes.cents > 999999999))) {
        throw new ApiError(400, 'Check the refund amount, names, and dates.');
      }
      for (const key of Object.keys(textFields)) {
        if (typeof changes[key] === 'string') changes[key] = changes[key].trim();
      }
      if (expectedDates.some(key => Object.hasOwn(changes, key))) {
        const saved = storage.listRefunds().find(refund => refund.id === refundId);
        if (!saved) throw new ApiError(404, 'Refund not found.');
        const { expectedFrom, expectedBy } = summarizeRefund({ ...saved, overrides: { ...saved.overrides, ...changes } });
        if (expectedFrom && expectedBy && expectedBy < expectedFrom) {
          throw new ApiError(400, 'Expected by must be on or after the first expected date.');
        }
      }
      if (!storage.updateRefund(refundId, changes)) throw new ApiError(404, 'Refund not found.');
      json(res, 200, storage.listRefunds().map(summarizeRefund));
      return;
    }
    if (path === '/api/attention/dismissals') {
      if (req.method === 'POST') {
        const bytes = await bodyBytes(req, 1024 * 1024);
        let keys;
        try { keys = JSON.parse(bytes.toString('utf8')); }
        catch { throw new ApiError(400, 'Invalid reminder request.'); }
        if (!Array.isArray(keys) || keys.length === 0 || !keys.every(key => typeof key === 'string' &&
          key.length <= 280 && /^(?:receipt|coverage|refund):[^\u0000-\u001f]+$/u.test(key))) {
          throw new ApiError(400, 'Choose reminders to clear.');
        }
        storage.dismissAttention(keys);
      } else if (req.method !== 'GET') {
        json(res, 405, { error: 'Method not allowed.' }, { Allow: 'GET, POST' });
        return;
      }
      json(res, 200, storage.listDismissedAttention());
      return;
    }
    if (path === '/api/settings') {
      if (req.method === 'GET') json(res, 200, { ...DEFAULT_SETTINGS, ...storage.getSettings() });
      else if (req.method === 'PATCH') {
        const bytes = await bodyBytes(req, 4096);
        let changes;
        try { changes = JSON.parse(bytes.toString('utf8')); }
        catch { throw new ApiError(400, 'Invalid settings request.'); }
        if (!isSettingsPatch(changes, accountCategories(storage))) throw new ApiError(400, 'Choose valid preference values.');
        json(res, 200, { ...DEFAULT_SETTINGS, ...storage.updateSettings(changes) });
      } else json(res, 405, { error: 'Method not allowed.' }, { Allow: 'GET, PATCH' });
      return;
    }
    if (path === '/api/assistant/transcribe' && req.method === 'POST') {
      if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'audio/webm') {
        throw new ApiError(415, 'Send the microphone recording as WebM audio.');
      }
      const controller = new AbortController();
      res.once('close', () => controller.abort());
      const audio = await bodyBytes(req, 2 * 1024 * 1024);
      const serviceUrl = allowScoutProxy && scoutServiceUrl();
      if (serviceUrl) {
        const { status, result } = await forwardScoutRequest(serviceUrl, path, 'audio/webm', audio, controller.signal);
        if (!res.destroyed) json(res, status, result);
        return;
      }
      const { status = 200, ...result } = await transcribeAssistantAudio(audio, controller.signal);
      if (!res.destroyed) json(res, status, result);
      return;
    }
    if (path === '/api/assistant' && req.method === 'POST') {
      const contentType = req.headers['content-type'] || '';
      const multipart = /^multipart\/form-data\s*;/i.test(contentType);
      const bytes = await bodyBytes(req, 128 * 1024 + (multipart ? SCOUT_ATTACHMENT_LIMIT : 0));
      const controller = new AbortController();
      res.once('close', () => controller.abort());
      const serviceUrl = allowScoutProxy && scoutServiceUrl();
      if (serviceUrl) {
        const { status, result } = await forwardScoutRequest(serviceUrl, path, contentType, bytes, controller.signal);
        if (!res.destroyed) json(res, status, result);
        return;
      }
      let input;
      let files = [];
      try {
        if (multipart) {
          const form = await new Response(bytes, { headers: { 'Content-Type': contentType } }).formData();
          input = JSON.parse(form.get('payload'));
          files = form.getAll('files');
          if (!files.every(file => file instanceof File && file.size > 0)) throw new Error('Invalid attachment');
        } else input = JSON.parse(bytes.toString('utf8'));
      } catch {
        throw new ApiError(400, 'Invalid assistant request.');
      }
      const clientDate = allowScoutProxy ? undefined : req.headers['x-purchasepilot-date'];
      const result = await interpretAssistantPrompt(input?.messages, controller.signal, files, input?.recentFiles, clientDate);
      if (!res.destroyed) {
        if (result.error) json(res, result.status, { error: result.error });
        else json(res, 200, result);
      }
      return;
    }
    if (path === '/api/categories') {
      if (req.method === 'GET') return json(res, 200, accountCategories(storage));
      if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed.' }, { Allow: 'GET, POST' });
      const bytes = await bodyBytes(req, 1024);
      let name;
      try { name = JSON.parse(bytes.toString('utf8'))?.name; }
      catch { throw new ApiError(400, 'Invalid category.'); }
      if (typeof name === 'string') name = name.normalize('NFKC').trim().replace(/[ \t]+/g, ' ');
      if (!validCategoryName(name)) throw new ApiError(400, 'Enter a category name up to 40 characters. Overall is reserved.');
      if (CATEGORIES.some(category => category.toLowerCase() === name.toLowerCase()) || !storage.addCustomCategory(name)) {
        throw new ApiError(409, 'A category with that name already exists.');
      }
      return json(res, 201, accountCategories(storage));
    }
    if (path === '/api/budgets' && req.method === 'GET') {
      json(res, 200, storage.listBudgets());
      return;
    }
    const budgetPeriod = /^\/api\/budgets\/([^/]+)$/.exec(path)?.[1];
    if (Object.hasOwn(BUDGET_PERIODS, budgetPeriod) && req.method === 'DELETE') {
      storage.deleteBudget(budgetPeriod);
      res.writeHead(204).end();
      return;
    }
    if (Object.hasOwn(BUDGET_PERIODS, budgetPeriod) && req.method === 'PATCH') {
      const bytes = await bodyBytes(req, 1024);
      let changes;
      try { changes = JSON.parse(bytes.toString('utf8')); } catch { throw new ApiError(400, 'Invalid category limit.'); }
      const existing = storage.listBudgets()[budgetPeriod];
      if (!existing || (existing.id ?? budgetPeriod) !== changes?.id) throw new ApiError(409, 'This budget changed. Reopen it and try again.');
      const { category, amount } = changes;
      if (typeof category !== 'string' || !Object.hasOwn(existing.categories, category) || !validBudgetLimit(amount, 0)) {
        throw new ApiError(400, 'Enter a category limit from $0.00 to $9,999,999.99.');
      }
      const categories = { ...existing.categories, [category]: amount };
      const total = categoryLimitTotal(categories);
      const fixed = explicitBudgetLimit(existing);
      if (fixed != null && total > fixed) throw new ApiError(400, `The overall limit must be at least ${money(total)} to cover your category limits.`);
      const saved = { ...existing, limit: fixed ?? total, categories };
      if (fixed != null) saved.fixedOverall = true;
      storage.saveBudget(budgetPeriod, saved);
      return json(res, 200, saved);
    }
    if (Object.hasOwn(BUDGET_PERIODS, budgetPeriod) && req.method === 'PUT') {
      const bytes = await bodyBytes(req, 65536);
      let budget;
      try { budget = JSON.parse(bytes.toString('utf8')); } catch { throw new ApiError(400, 'Invalid budget.'); }
      const names = new Set(accountCategories(storage));
      if (!budget || (budget.limit !== null && !validBudgetLimit(budget.limit, 1)) || !budget.categories || typeof budget.categories !== 'object' ||
          Array.isArray(budget.categories) || !Object.entries(budget.categories).every(([name, amount]) => names.has(name) && validBudgetLimit(amount, 0))) {
        throw new ApiError(400, 'Enter category limits from $0.00 or an overall limit from $0.01, up to $9,999,999.99.');
      }
      if (budget.limit === null && !Object.keys(budget.categories).length) {
        throw new ApiError(400, 'Enter at least one overall or category limit.');
      }
      const categoryTotal = categoryLimitTotal(budget.categories);
      if (budget.limit !== null && categoryTotal > budget.limit) {
        throw new ApiError(400, `The overall limit must be at least ${money(categoryTotal)} to cover your category limits.`);
      }
      const existing = storage.listBudgets()[budgetPeriod];
      const saved = { id: existing ? existing.id ?? budgetPeriod : randomUUID(), limit: budget.limit ?? categoryTotal, categories: budget.categories };
      if (budget.limit !== null && Object.keys(budget.categories).length) saved.fixedOverall = true;
      if (budgetPeriod === 'custom') {
        const { from, through } = budget;
        if (!validDate(from) || !validDate(through) || through < from) {
          throw new ApiError(400, 'Enter a valid start date and an end date on or after it.');
        }
        Object.assign(saved, { from, through });
      }
      storage.saveBudget(budgetPeriod, saved);
      json(res, 200, saved);
      return;
    }
    if (path === '/api/coverage' || path.startsWith('/api/coverage/')) {
      await handleCoverage(req, res, storage, path);
      return;
    }
    if (path === '/api/purchases/export' && req.method === 'GET') {
      res.setHeader('Content-Disposition', 'attachment; filename="purchasepilot-receipts.json"');
      await purchases(req, res, storage);
      return;
    }
    if (path.startsWith('/api/purchases/private/') && req.method === 'GET') {
      const id = path.slice('/api/purchases/private/'.length);
      const record = JSON.parse(storage.getPurchases().records).find(purchase => purchase.id === id);
      if (!record) throw new ApiError(404, 'Purchase not found.');
      json(res, 200, { payment: record.payment, notes: record.notes });
      return;
    }
    if (path === '/api/purchases') {
      await purchases(req, res, storage, privacy);
      return;
    }
    if (path === '/api/receipts/status' && req.method === 'GET') {
      json(res, 200, await receiptStatuses(storage, privacy));
      return;
    }
    if (path === '/api/receipts') {
      await receipts(req, res, storage);
      return;
    }
    const receiptId = /^\/api\/receipts\/([\da-f-]{36})$/u.exec(path)?.[1];
    if (receiptId && req.method === 'DELETE') {
      const result = storage.deleteReceipt(receiptId);
      if (!result) throw new ApiError(404, 'This receipt was already removed.');
      json(res, 200, result);
      return;
    }
    const unlinkedReceipt = /^\/api\/receipts\/([\da-f-]{36})\/unlinked$/u.exec(path);
    if (unlinkedReceipt && req.method === 'DELETE') {
      if (!storage.deleteUnlinkedImage(unlinkedReceipt[1])) {
        throw new ApiError(409, 'This receipt was already removed or is linked to a purchase or protection plan.');
      }
      json(res, 200, {});
      return;
    }
    const reviewMatch = /^\/api\/receipts\/([\da-f-]{36})\/review-preview$/u.exec(path);
    if (reviewMatch && req.method === 'PATCH') {
      const bytes = await bodyBytes(req, 4096);
      let fields;
      try { fields = JSON.parse(bytes.toString('utf8')); }
      catch { throw new ApiError(400, 'Invalid receipt preview.'); }
      const review = storage.updateImageReview(reviewMatch[1], receiptReview(fields));
      if (!review) throw new ApiError(404, 'Receipt not found.');
      json(res, 200, review);
      return;
    }
    if (path === '/api/policy-documents') {
      await policyDocuments(req, res, storage);
      return;
    }
    if (path === '/api/cards') {
      if (req.method === 'GET') {
        const expires = privacy?.cardAccessUntil?.();
        if (!expires) {
          return json(res, 403, { error: 'Verify with your authenticator to view saved cards.', setupRequired: !privacy?.summaries });
        }
        return json(res, 200, storage.listCards(), { 'X-Card-Access-Expires': String(expires) });
      }
      if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed.' }, { Allow: 'GET, POST' });
      const bytes = await bodyBytes(req, 4096);
      let input;
      try { input = JSON.parse(bytes.toString('utf8')); }
      catch { throw new ApiError(400, 'Invalid card details.'); }
      const id = storage.addCard(cardProfile(input));
      if (!privacy?.cardAccessUntil?.()) {
        res.writeHead(204).end();
        return;
      }
      if (!id) throw new ApiError(409, 'This card is already saved.');
      return json(res, 201, { id });
    }
    const cardId = /^\/api\/cards\/([\da-f-]{36})$/u.exec(path)?.[1];
    if (cardId) {
      if (req.method !== 'DELETE') return json(res, 405, { error: 'Method not allowed.' }, { Allow: 'DELETE' });
      if (!privacy?.cardAccessUntil?.()) throw new ApiError(403, 'Verify with your authenticator to manage saved cards.');
      if (!storage.deleteCard(cardId)) throw new ApiError(404, 'Card not found.');
      res.writeHead(204).end();
      return;
    }
    const policyMatch = /^\/api\/policy-documents\/([\da-f-]{36})\/pdf$/u.exec(path);
    if (policyMatch) {
      if (req.method !== 'GET') {
        json(res, 405, { error: 'Method not allowed.' }, { Allow: 'GET' });
        return;
      }
      const document = storage.getPolicyDocument(policyMatch[1]);
      if (document) {
        res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Length': document.content.length,
          'X-Frame-Options': 'SAMEORIGIN',
        }).end(document.content);
        return;
      }
    }
    const match = /^\/api\/receipts\/([\da-f-]{36})\/(image|email|pdf-fields|pdf)$/u.exec(path);
    if (match) {
      if (req.method !== 'GET') {
        json(res, 405, { error: 'Method not allowed.' }, { Allow: 'GET' });
        return;
      }
      const image = storage.getImage(match[1]);
      if (image) {
        if (match[2] === 'email') {
          if (image.type !== 'message/rfc822') throw new ApiError(404, 'Email not found.');
          json(res, 200, await emailReceiptFields(image.content));
          return;
        }
        if (match[2] === 'pdf-fields') {
          if (image.type !== 'application/pdf') throw new ApiError(404, 'PDF receipt not found.');
          json(res, 200, await pdfReceiptFields(image.content));
          return;
        }
        if (match[2] === 'pdf') {
          if (image.type !== 'application/pdf') throw new ApiError(404, 'PDF receipt not found.');
          res.writeHead(200, { 'Content-Type': image.type, 'Content-Length': image.content.length,
            'Content-Disposition': 'inline', 'X-Frame-Options': 'SAMEORIGIN' }).end(image.content);
          return;
        }
        if (image.type === 'message/rfc822') res.setHeader('Content-Disposition', 'attachment; filename="confirmation.eml"');
        if (image.type === 'application/pdf') res.setHeader('Content-Disposition', 'attachment; filename="receipt.pdf"');
        res.writeHead(200, { 'Content-Type': image.type, 'Content-Length': image.content.length }).end(image.content);
        return;
      }
    }
    json(res, 404, { error: 'Not found.' });
  } catch (error) {
    if (!(error instanceof ApiError)) console.error(error);
    json(res, error.status || 500, { error: error.status ? error.message : 'PurchasePilot could not finish this request.' });
  }
}
