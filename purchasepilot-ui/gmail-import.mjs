import { createHash, randomUUID } from 'node:crypto';
import { emailReceiptFields } from './api.mjs';
import { DEFAULT_SETTINGS, centsFromInput, receiptReview, validatePurchase } from './dist/model.js';
import { parseEmail } from './email.mjs';
import { refundEvent } from './refunds.mjs';

export const emailLimit = 12 * 1024 * 1024;
export const validGmailToken = token => typeof token === 'string' && /^[A-Za-z0-9_-]{43,128}$/.test(token);

export function gmailReceiptName(encoded = 'Gmail%20receipt.eml') {
  try {
    const name = decodeURIComponent(encoded).trim();
    if (name.length <= 255 && /\.eml$/i.test(name) && !/[\u0000-\u001f\u007f]/u.test(name)) return name;
  } catch {}
  throw Object.assign(new Error('Invalid receipt filename.'), { status: 400 });
}

function readConfig(env) {
  try {
    const url = new URL(env.PURCHASEPILOT_GMAIL_QUEUE_URL);
    const token = env.PURCHASEPILOT_GMAIL_PULL_TOKEN;
    const username = env.PURCHASEPILOT_GMAIL_ACCOUNT?.trim();
    if (url.protocol === 'https:' && url.href === url.origin + '/gmail/receipts' && username && validGmailToken(token)) {
      return { url, token, username };
    }
  } catch {}
}

async function readReceipt(response) {
  const id = response.headers.get('X-Receipt-Id');
  const limit = emailLimit + 3072;
  const length = Number(response.headers.get('Content-Length'));
  if (!id || !/^[a-f\d]{64}$/.test(id) || length < 1 || length > limit) {
    await response.body?.cancel();
    throw new Error('Invalid receipt from Gmail connector.');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let downloaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    downloaded += value.length;
    if (downloaded > length) {
      await reader.cancel();
      throw new Error('Gmail receipt exceeds its declared length.');
    }
    chunks.push(value);
  }
  const data = Buffer.concat(chunks);
  const newline = data.indexOf(10);
  if (newline < 1 || newline > 3071) throw new Error('Invalid receipt name from Gmail connector.');
  const name = gmailReceiptName(data.subarray(0, newline).toString());
  const bytes = data.subarray(newline + 1);
  if (bytes.length > emailLimit || createHash('sha256').update(bytes).digest('hex') !== id) {
    throw new Error('Gmail receipt contents did not match.');
  }
  return { id, name, bytes };
}

// A stable receipt ID makes a retry safe if the desktop saved it but the acknowledgement was lost.
export function gmailReceiptId(id) {
  const hex = createHash('sha256').update('PurchasePilot Gmail receipt:' + id).digest('hex');
  return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-8' + hex.slice(13, 16) + '-a' + hex.slice(17, 20) + '-' + hex.slice(20, 32);
}

function purchaseFromEmail(fields, storage) {
  const item = fields.item?.trim();
  if (!item || /^(?:your receipt|receipt|order confirmation|thank you for your order)[.!]?$/i.test(item) || validatePurchase(fields)) return;
  return {
    id: randomUUID(), item, store: fields.store.trim(), date: fields.date, purchaseDateSource: fields.dateSource,
    cents: centsFromInput(fields.amount), category: fields.category, payment: fields.payment || '', notes: fields.notes || '',
    returnBy: fields.returnBy || '', warrantyEnd: fields.warrantyEnd || '', returned: false,
    countTowardsBudget: storage.getSettings().countNewPurchases ?? DEFAULT_SETTINGS.countNewPurchases,
  };
}

export function importGmailReceipt(storage, { id, name, bytes, fields, refund }, autoSave, options) {
  if (refund) return storage.importRefund(refund).added ? 'refund' : 'duplicate';
  const purchase = autoSave && purchaseFromEmail(fields, storage);
  return storage.importEmailReceipt(id, name, bytes, receiptReview(fields), purchase, options);
}

export function createGmailImport(env = process.env, fetchReceipt = fetch) {
  const legacyConfig = readConfig(env);
  const active = new Map();
  async function request(config, suffix, method) {
    const response = await fetchReceipt(config.url.href + suffix, {
      method, redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: { Authorization: 'Bearer ' + config.token },
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401) throw Object.assign(new Error('Gmail was disconnected.'), { disconnected: true });
      throw new Error('Gmail connector rejected the request.');
    }
    return response;
  }
  async function pull(storage, config) {
    const reviewIds = [];
    let refunds = 0;
    let purchases = 0;
    let possibleDuplicates = 0;
    const changes = () => ({ imported: reviewIds.length, ...(reviewIds.length && { reviewIds }), ...(refunds && { refunds }),
      ...(purchases && { purchases }), ...(possibleDuplicates && { possibleDuplicates }) });
    for (let count = 0; count < 6; count++) {
      try {
        const response = await request(config, '/next', 'GET');
        if (response.status === 204) break;
        const { id, name, bytes } = await readReceipt(response);
        const localId = gmailReceiptId(id);
        const mail = await parseEmail(bytes).catch(() => undefined);
        const refund = mail && refundEvent(mail, bytes);
        const fields = mail && !refund ? await emailReceiptFields(bytes, mail).catch(() => ({})) : {};
        const result = importGmailReceipt(storage, { id: localId, name, bytes, fields, refund }, fields.cardAlert);
        if (result === 'refund') refunds++;
        if (result === 'purchase') purchases++;
        if (result === 'possible-duplicate') possibleDuplicates++;
        if (result === 'receipt' || result === 'possible-duplicate') reviewIds.push(localId);
        await request(config, '/' + id, 'DELETE');
      } catch (error) {
        if (error.disconnected && config !== legacyConfig) return { enabled: false, ...changes(), disconnected: true };
        return { enabled: true, ...changes(), retry: true };
      }
    }
    return { enabled: true, ...changes() };
  }
  return (username, openAccountStorage, connection) => {
    const config = connection || (legacyConfig?.username === username ? legacyConfig : undefined);
    if (!config) return { enabled: false, imported: 0 };
    const storage = openAccountStorage();
    if (!active.has(storage)) active.set(storage, pull(storage, config).finally(() => active.delete(storage)));
    return active.get(storage);
  };
}
