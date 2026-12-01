import { BUDGET_PERIODS, CATEGORIES, isRecord, money, POLICY_DOCUMENT_LIMIT, validDate } from './dist/model.js';
import { readEmail } from './email.mjs';
import { handleCoverage } from './coverage.mjs';

const imageLimit = 12 * 1024 * 1024;
const recordLimit = 8 * 1024 * 1024;
const imageSignatures = {
  'image/jpeg': bytes => bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
  'image/png': bytes => bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')),
  'image/webp': bytes => bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
};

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
    if (!summaries && !saved.some(record => record.receiptImageId && !record.addedAt)) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ETag: etag }).end(records);
      return;
    }
    const uploaded = new Map(storage.listImages().map(image => [image.id, image.createdAt]));
    json(res, 200, saved.map(record => {
      const addedAt = uploaded.get(record.receiptImageId);
      const purchase = addedAt && !record.addedAt ? { ...record, addedAt } : record;
      return summaries ? purchaseSummary(purchase) : purchase;
    }), { ETag: etag });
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

async function receipts(req, res, storage) {
  if (req.method === 'GET') {
    json(res, 200, storage.listImages());
    return;
  }
  if (req.method !== 'POST') {
    json(res, 405, { error: 'Method not allowed.' }, { Allow: 'GET, POST' });
    return;
  }
  const type = req.headers['content-type']?.toLowerCase();
  if (type !== 'message/rfc822' && !Object.hasOwn(imageSignatures, type)) {
    throw new ApiError(415, 'Choose a receipt photo or an .eml confirmation email.');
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
  const image = await bodyBytes(req, imageLimit);
  let emailFields;
  if (type === 'message/rfc822') {
    try { emailFields = await readEmail(image); }
    catch { throw new ApiError(400, 'Could not read this email. Export the original message as an .eml file.'); }
  } else if (!imageSignatures[type](image)) {
    throw new ApiError(400, 'The file does not match the selected image format.');
  }
  json(res, 201, { ...storage.addImage(name, type, image), emailFields });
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

export async function handleApi(req, res, storage, path, privacy) {
  try {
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
    if (Object.hasOwn(BUDGET_PERIODS, budgetPeriod) && req.method === 'PUT') {
      const bytes = await bodyBytes(req, 4096);
      let budget;
      try { budget = JSON.parse(bytes.toString('utf8')); } catch { throw new ApiError(400, 'Invalid budget.'); }
      const validLimit = amount => Number.isSafeInteger(amount) && amount > 0 && amount <= 999999999;
      if (!budget || (budget.limit !== null && !validLimit(budget.limit)) || !budget.categories || typeof budget.categories !== 'object' ||
          Array.isArray(budget.categories) || !Object.entries(budget.categories).every(([name, amount]) => CATEGORIES.includes(name) && validLimit(amount))) {
        throw new ApiError(400, 'Enter positive budget limits up to $9,999,999.99.');
      }
      if (budget.limit === null && !Object.keys(budget.categories).length) {
        throw new ApiError(400, 'Enter at least one overall or category limit.');
      }
      const categoryTotal = Object.values(budget.categories).reduce((total, amount) => total + amount, 0);
      if (budget.limit !== null && categoryTotal > budget.limit) {
        throw new ApiError(400, `The overall limit must be at least ${money(categoryTotal)} to cover your category limits.`);
      }
      const saved = { limit: budget.limit ?? categoryTotal, categories: budget.categories };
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
      const entries = storage.listImages();
      json(res, 200, privacy?.summaries ? entries.map(({ id }) => ({ id })) : entries);
      return;
    }
    if (path === '/api/receipts') {
      await receipts(req, res, storage);
      return;
    }
    const unlinkedReceipt = /^\/api\/receipts\/([\da-f-]{36})\/unlinked$/u.exec(path);
    if (unlinkedReceipt && req.method === 'DELETE') {
      if (!storage.deleteUnlinkedImage(unlinkedReceipt[1])) {
        throw new ApiError(409, 'This receipt was already removed or is linked to a purchase.');
      }
      json(res, 200, {});
      return;
    }
    if (path === '/api/policy-documents') {
      await policyDocuments(req, res, storage);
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
    const match = /^\/api\/receipts\/([\da-f-]{36})\/(image|email)$/u.exec(path);
    if (match) {
      if (req.method !== 'GET') {
        json(res, 405, { error: 'Method not allowed.' }, { Allow: 'GET' });
        return;
      }
      const image = storage.getImage(match[1]);
      if (image) {
        if (match[2] === 'email') {
          if (image.type !== 'message/rfc822') throw new ApiError(404, 'Email not found.');
          json(res, 200, await readEmail(image.content));
          return;
        }
        if (image.type === 'message/rfc822') res.setHeader('Content-Disposition', 'attachment; filename="confirmation.eml"');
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
