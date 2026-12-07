import { createHash, createHmac, randomBytes } from 'node:crypto';
import { BUDGET_PERIODS, CATEGORIES, isRecord, isSettingsPatch, POLICY_DOCUMENT_LIMIT, validCategoryName, validDate } from './dist/model.js';
import { refundStatuses } from './dist/refund-model.js';
import { imageSignatures } from './receipt-formats.mjs';

export const backupLimit = 128 * 1024 * 1024;
const format = 'PurchasePilot backup';
const version = 1;
const reviewKey = randomBytes(32);
const object = value => value != null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string';
const uuid = value => text(value) && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/u.test(value);
const name = value => text(value) && value.length > 0 && value.length <= 255 && !/[\x00-\x1f\x7f]/u.test(value);
const timestamp = value => text(value) && Number.isFinite(Date.parse(value));
const money = value => Number.isSafeInteger(value) && value >= 0;
const pdf = 'application/pdf';
const email = 'message/rfc822';

export class BackupError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function check(condition, section) {
  if (!condition) throw new BackupError(400, 'Invalid backup: ' + section + '.');
}

function exactKeys(row, keys) {
  return object(row) && Object.keys(row).length === keys.length && keys.every(key => Object.hasOwn(row, key));
}

function structured(value, test) {
  if (!text(value)) return false;
  try {
    return test(JSON.parse(value));
  } catch {
    return false;
  }
}

function fileBytes(content, type) {
  check(text(content) && content.length > 0 && content.length <= Math.ceil(POLICY_DOCUMENT_LIMIT / 3) * 4,
    'attachment content');
  const bytes = Buffer.from(content, 'base64');
  check(bytes.length <= POLICY_DOCUMENT_LIMIT && bytes.toString('base64') === content, 'attachment encoding');
  const valid = type === pdf ? bytes.toString('ascii', 0, 5) === '%PDF-' :
    type === email ? bytes.length > 0 : Object.hasOwn(imageSignatures, type) && imageSignatures[type](bytes);
  check(valid, 'attachment file type');
  return bytes;
}

function validRefund(details) {
  if (!object(details) || !Array.isArray(details.events) || !details.events.length || !object(details.overrides)) return false;
  return details.events.every(event => object(event) && text(event.id) && Array.isArray(event.keys) && event.keys.every(text) &&
    Object.hasOwn(refundStatuses, event.status) && text(event.topic) &&
    Object.entries(event).every(([key, value]) => key === 'keys' ||
      (['purchaseCents', 'refundCents'].includes(key) ? money(value) : text(value)))) &&
    Object.entries(details.overrides).every(([key, value]) => value === null || (key === 'cents' ? money(value) : text(value)));
}

function validCoverage(details) {
  return object(details) && text(details.plan) && details.plan.trim().length > 0 &&
    Object.entries(details).every(([key, value]) => key === 'endEstimated' ? typeof value === 'boolean' : text(value)) &&
    ['purchased', 'starts', 'ends'].every(key => !details[key] || validDate(details[key])) &&
    (!details.starts || !details.ends || details.starts <= details.ends);
}

function validBudget(details, period, categories) {
  return object(details) && money(details.limit) && object(details.categories) &&
    (details.id === undefined || uuid(details.id) || details.id === period) &&
    (details.fixedOverall === undefined || typeof details.fixedOverall === 'boolean') &&
    Object.entries(details.categories).every(([key, amount]) => categories.includes(key) && money(amount)) &&
    (period !== 'custom' || (validDate(details.from) && validDate(details.through) && details.from <= details.through));
}

// Explicit allowlist. Account records, auth state, saved cards and integration state never enter the archive.
const tables = {
  custom_categories: ['key', 'name'],
  app_settings: ['id', 'details'],
  budgets: ['period', 'details'],
  refunds: ['id', 'details'],
  dismissed_attention: ['key'],
  receipt_images: ['id', 'name', 'type', 'createdAt', 'content', 'review'],
  policy_documents: ['id', 'name', 'content'],
  coverage: ['id', 'details', 'name', 'type', 'content'],
};

function parseBackup(bytes) {
  let archive;
  try { archive = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new BackupError(400, 'Choose a valid PurchasePilot backup file.'); }
  check(exactKeys(archive, ['format', 'version', 'createdAt', 'purchases', 'data']) && archive.format === format, 'file format');
  check(archive.version === version, 'unsupported version');
  const { createdAt, purchases, data } = archive;
  check(timestamp(createdAt), 'creation date');
  check(exactKeys(data, Object.keys(tables)), 'data sections');
  for (const [table, columns] of Object.entries(tables)) {
    const rows = data[table];
    const keys = columns.includes('content') ? [...columns, 'sha256'] : columns;
    check(Array.isArray(rows) && rows.every(row => exactKeys(row, keys)) &&
      new Set(rows.map(row => row[columns[0]])).size === rows.length, table);
  }
  check(data.custom_categories.every(row => validCategoryName(row.name) && row.key === row.name.toLowerCase()), 'custom categories');
  const categories = [...CATEGORIES, ...data.custom_categories.map(row => row.name)];
  check(data.app_settings.every(row => row.id === 1 && structured(row.details, details =>
    object(details) && (!Object.keys(details).length || isSettingsPatch(details, categories)))), 'preferences');
  check(data.budgets.every(row => text(row.period) && Object.hasOwn(BUDGET_PERIODS, row.period) &&
    structured(row.details, details => validBudget(details, row.period, categories))), 'budgets');
  check(data.refunds.every(row => uuid(row.id) && structured(row.details, validRefund)), 'refunds');
  check(data.dismissed_attention.every(row =>
    text(row.key) && row.key.length <= 280 && /^(receipt|coverage|refund):[^\x00-\x1f]+$/u.test(row.key)), 'dismissed reminders');
  check(data.receipt_images.every(row => uuid(row.id) && name(row.name) && text(row.type) && timestamp(row.createdAt) &&
    (row.review === null || structured(row.review, review => object(review) &&
      Object.entries(review).every(([key, value]) => key === 'cents' ? money(value) :
        ['store', 'date', 'item'].includes(key) ? text(value) : key === 'possibleDuplicate' && typeof value === 'boolean')))), 'receipt files');
  check(data.policy_documents.every(row => uuid(row.id) && name(row.name)), 'policy documents');
  check(data.coverage.every(row => uuid(row.id) && name(row.name) && [pdf, email].includes(row.type) &&
    structured(row.details, validCoverage)), 'warranties and protection plans');

  const receiptTypes = new Map(data.receipt_images.map(row => [row.id, row.type]));
  const policyIds = new Set(data.policy_documents.map(row => row.id));
  check(Array.isArray(purchases) && purchases.every(row => object(row) && text(row.date) &&
    ['returnBy', 'warrantyEnd'].every(key => row[key] == null || text(row[key])) &&
    isRecord(row) && categories.includes(row.category)) &&
    new Set(purchases.map(row => row.id)).size === purchases.length, 'purchases');
  for (const record of purchases) {
    // Legacy purchases may retain a reference to an attachment that was already deleted.
    const imageType = receiptTypes.get(record.receiptImageId);
    check((record.receiptImageId === undefined || text(record.receiptImageId)) &&
      (!imageType || (record.receiptFileType === pdf ? imageType === pdf : imageType !== email)) &&
      (record.receiptEmailId === undefined || (text(record.receiptEmailId) &&
        (!receiptTypes.has(record.receiptEmailId) || receiptTypes.get(record.receiptEmailId) === email))) &&
      (record.policyDocumentIds ?? []).every(id => policyIds.has(id)), 'purchase attachments');
  }
  const coverageSources = new Set();
  for (const row of data.coverage) {
    const { sourceReceiptId } = JSON.parse(row.details);
    if (sourceReceiptId === undefined) continue;
    check(receiptTypes.get(sourceReceiptId) === row.type && !coverageSources.has(sourceReceiptId), 'linked warranty files');
    coverageSources.add(sourceReceiptId);
  }
  for (const table of ['receipt_images', 'policy_documents', 'coverage']) {
    for (const row of data[table]) {
      row.content = fileBytes(row.content, row.type ?? pdf);
      check(row.sha256 === createHash('sha256').update(row.content).digest('hex'), 'attachment checksum');
    }
  }
  return archive;
}

function summary({ purchases, data, createdAt }) {
  return {
    createdAt,
    purchases: purchases.length,
    photos: data.receipt_images.filter(row => row.type !== pdf && row.type !== email).length,
    receiptPdfs: data.receipt_images.filter(row => row.type === pdf).length,
    receiptEmails: data.receipt_images.filter(row => row.type === email).length,
    policies: data.policy_documents.length,
    warranties: data.coverage.length,
    refunds: data.refunds.length,
    budgets: data.budgets.length,
    categories: data.custom_categories.length,
    preferences: data.app_settings.reduce((count, row) => count + Object.keys(JSON.parse(row.details)).length, 0),
    reminders: data.dismissed_attention.length,
  };
}

export function backupStorage(db) {
  const readPurchases = db.prepare('SELECT records FROM purchase_state WHERE id = 1');
  const readTables = Object.entries(tables).map(([table, columns]) => ({
    table, columns,
    read: db.prepare(`SELECT ${columns.join(', ')} FROM ${table} ORDER BY rowid`),
    any: db.prepare(`SELECT 1 FROM ${table} LIMIT 1`),
    clear: db.prepare(`DELETE FROM ${table}`),
    insert: db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`),
  }));
  const storeId = randomBytes(16).toString('hex');
  const dataVersion = db.prepare('PRAGMA data_version');
  const changes = db.prepare('SELECT total_changes() AS count');
  const hasData = () => readPurchases.get().records !== '[]' || readTables.some(({ any }) => any.get());
  const reviewToken = digest => createHmac('sha256', reviewKey)
    .update(JSON.stringify([storeId, dataVersion.get().data_version, changes.get().count, digest])).digest('hex');

  function transaction(mode, operation) {
    db.exec(mode);
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  return {
    createBackup() {
      return transaction('BEGIN', () => {
        const header = JSON.stringify({ format, version, createdAt: new Date().toISOString() });
        const start = header.slice(0, -1) + ',"purchases":' + readPurchases.get().records + ',"data":{';
        const chunks = [start];
        let size = Buffer.byteLength(start) + 2;
        function append(chunk) {
          size += Buffer.byteLength(chunk);
          if (size > backupLimit) throw new BackupError(413, 'This account exceeds the 128 MiB backup limit.');
          chunks.push(chunk);
        }
        for (const [index, { table, read }] of readTables.entries()) {
          append((index ? ',' : '') + JSON.stringify(table) + ':[');
          let separator = '';
          for (const row of read.iterate()) {
            if (Object.hasOwn(row, 'content')) {
              row.sha256 = createHash('sha256').update(row.content).digest('hex');
              row.content = Buffer.from(row.content.buffer, row.content.byteOffset, row.content.byteLength).toString('base64');
            }
            append(separator + JSON.stringify(row));
            separator = ',';
          }
          append(']');
        }
        chunks.push('}}');
        return chunks.join('');
      });
    },
    previewBackup(bytes) {
      const archive = parseBackup(bytes);
      const digest = createHash('sha256').update(bytes).digest('hex');
      return transaction('BEGIN', () => ({ ...summary(archive), replacesData: hasData(), token: reviewToken(digest) }));
    },
    restoreBackup(bytes, token, replace) {
      const archive = parseBackup(bytes);
      const digest = createHash('sha256').update(bytes).digest('hex');
      transaction('BEGIN IMMEDIATE', () => {
        if (token !== reviewToken(digest)) throw new BackupError(409, 'The backup or account data changed. Review the backup again.');
        if (hasData() && !replace) throw new BackupError(409, 'Confirm replacement of this account’s existing data.');
        for (const { table, columns, clear, insert } of readTables) {
          clear.run();
          for (const row of archive.data[table]) insert.run(...columns.map(column => row[column]));
        }
        db.prepare('UPDATE purchase_state SET records = ?, revision = revision + 1 WHERE id = 1')
          .run(JSON.stringify(archive.purchases));
      });
    },
  };
}
