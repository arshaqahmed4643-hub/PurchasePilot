import { isRecord, POLICY_DOCUMENT_LIMIT } from './dist/model.js';
import { parseEmail, readEmail } from './email.mjs';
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

async function purchases(req, res, storage) {
  if (req.method === 'GET') {
    const { records, etag } = storage.getPurchases();
    const saved = JSON.parse(records);
    if (!saved.some(record => record.receiptImageId && !record.addedAt)) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ETag: etag }).end(records);
      return;
    }
    const uploaded = new Map(storage.listImages().map(image => [image.id, image.createdAt]));
    json(res, 200, saved.map(record => {
      const addedAt = uploaded.get(record.receiptImageId);
      return addedAt && !record.addedAt ? { ...record, addedAt } : record;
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
  if (!Array.isArray(records) || !records.every(record => isRecord(record) &&
      (record.receiptImageId === undefined || typeof record.receiptImageId === 'string')) ||
      new Set(records.map(record => record.id)).size !== records.length) {
    throw new ApiError(400, 'Invalid purchase records.');
  }
  if (records.some(record => record.policyDocumentIds?.length)) {
    const documentIds = new Set(storage.listPolicyDocuments().map(document => document.id));
    if (records.some(record => record.policyDocumentIds?.some(id => !documentIds.has(id)))) {
      throw new ApiError(400, 'A linked policy document could not be found.');
    }
  }
  const result = storage.savePurchases(JSON.stringify(records), req.headers['if-match']);
  if (result.conflict) {
    json(res, 412, { error: 'Purchases have changed. Reload and retry.' }, { ETag: result.etag });
    return;
  }
  json(res, 200, records, { ETag: result.etag });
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
  if (type === 'message/rfc822') {
    try { await parseEmail(image); }
    catch { throw new ApiError(400, 'Could not read this email. Export the original message as an .eml file.'); }
  } else if (!imageSignatures[type](image)) {
    throw new ApiError(400, 'The file does not match the selected image format.');
  }
  json(res, 201, storage.addImage(name, type, image));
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

export async function handleApi(req, res, storage, path) {
  try {
    if (path === '/api/coverage' || path.startsWith('/api/coverage/')) {
      await handleCoverage(req, res, storage, path);
      return;
    }
    if (path === '/api/purchases') {
      await purchases(req, res, storage);
      return;
    }
    if (path === '/api/receipts') {
      await receipts(req, res, storage);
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
