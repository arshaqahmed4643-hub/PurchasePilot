import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { backupStorage } from './backup.mjs';

export function openStorage(directory) {
  mkdirSync(directory, { recursive: true });
  const db = new DatabaseSync(join(directory, 'purchases.sqlite'));
  db.exec(`
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS app_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      details TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS gmail_connection (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      encrypted BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS gmail_auto_connection (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      encrypted BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS gmail_auto_processed (
      digest TEXT PRIMARY KEY
    );
    CREATE TABLE IF NOT EXISTS local_email_imports (id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS email_downloads (id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS dismissed_attention (key TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS budgets (period TEXT PRIMARY KEY, details TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS custom_categories (key TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS refunds (id TEXT PRIMARY KEY, details TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS purchase_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      records TEXT NOT NULL,
      revision INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO purchase_state VALUES (1, '[]', 0);
    CREATE TABLE IF NOT EXISTS receipt_images (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      content BLOB NOT NULL,
      review TEXT
    );
    CREATE TABLE IF NOT EXISTS policy_documents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      content BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS card_profiles (
      id TEXT PRIMARY KEY,
      issuer TEXT NOT NULL,
      issuerName TEXT NOT NULL COLLATE NOCASE,
      product TEXT,
      name TEXT NOT NULL COLLATE NOCASE,
      last4 TEXT CHECK (last4 IS NULL OR last4 GLOB '[0-9][0-9][0-9][0-9]'),
      UNIQUE (issuer, issuerName, name)
    );
    CREATE TABLE IF NOT EXISTS coverage (
      id TEXT PRIMARY KEY,
      details TEXT NOT NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      content BLOB NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS coverage_receipt
      ON coverage(json_extract(details, '$.sourceReceiptId'))
      WHERE json_extract(details, '$.sourceReceiptId') IS NOT NULL;
  `);
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!db.prepare('PRAGMA table_info(receipt_images)').all().some(column => column.name === 'review')) {
      db.exec('ALTER TABLE receipt_images ADD COLUMN review TEXT');
    }
    if (!db.prepare('PRAGMA table_info(card_profiles)').all().some(column => column.name === 'last4')) {
      db.exec("ALTER TABLE card_profiles ADD COLUMN last4 TEXT CHECK (last4 IS NULL OR last4 GLOB '[0-9][0-9][0-9][0-9]')");
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  const readPurchases = db.prepare('SELECT records, revision FROM purchase_state WHERE id = 1');
  const writePurchases = db.prepare('UPDATE purchase_state SET records = ?, revision = revision + 1 WHERE id = 1');
  const allImages = db.prepare('SELECT id, name, type, createdAt, review FROM receipt_images ORDER BY createdAt DESC, rowid DESC');
  const insertImage = db.prepare('INSERT INTO receipt_images (id, name, type, createdAt, content, review) VALUES (?, ?, ?, ?, ?, ?)');
  const insertImageOnce = db.prepare('INSERT INTO receipt_images (id, name, type, createdAt, content, review) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING');
  const markLocalEmailImport = db.prepare('INSERT OR IGNORE INTO local_email_imports (id) VALUES (?)');
  const findEmailDownload = db.prepare('SELECT 1 FROM email_downloads WHERE id = ?');
  const markEmailDownload = db.prepare('INSERT OR IGNORE INTO email_downloads (id) VALUES (?)');
  const sameEmail = db.prepare("SELECT 1 FROM receipt_images WHERE type = 'message/rfc822' AND id <> ? AND content = ? LIMIT 1");
  const updateImageReview = db.prepare(`
    UPDATE receipt_images SET review = json_patch(COALESCE(review, '{}'), ?) WHERE id = ? RETURNING review
  `);
  const cacheImageReview = db.prepare('UPDATE receipt_images SET review = ? WHERE id = ? AND review IS NULL');
  const getImage = db.prepare('SELECT name, type, content FROM receipt_images WHERE id = ?');
  const imageCreatedAt = db.prepare('SELECT createdAt FROM receipt_images WHERE id = ?');
  const imageExists = db.prepare('SELECT 1 FROM receipt_images WHERE id = ?');
  const deleteImage = db.prepare('DELETE FROM receipt_images WHERE id = ?');
  const unlinkedImage = `WHERE id = ? AND NOT EXISTS (
      SELECT 1 FROM purchase_state, json_each(purchase_state.records)
      WHERE json_extract(value, '$.receiptImageId') = receipt_images.id
         OR json_extract(value, '$.receiptEmailId') = receipt_images.id
    ) AND NOT EXISTS (
      SELECT 1 FROM coverage WHERE json_extract(details, '$.sourceReceiptId') = receipt_images.id
    )`;
  const deleteUnlinkedImage = db.prepare('DELETE FROM receipt_images ' + unlinkedImage);
  const findPendingImage = db.prepare('SELECT createdAt FROM receipt_images ' + unlinkedImage);
  const allPolicies = db.prepare('SELECT id, name FROM policy_documents ORDER BY rowid DESC');
  const insertPolicy = db.prepare('INSERT INTO policy_documents (id, name, content) VALUES (?, ?, ?)');
  const getPolicy = db.prepare('SELECT name, content FROM policy_documents WHERE id = ?');
  const allCards = db.prepare('SELECT id, issuer, issuerName, product, name, last4 FROM card_profiles ORDER BY rowid DESC');
  const insertCard = db.prepare('INSERT INTO card_profiles (id, issuer, issuerName, product, name, last4) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING');
  const deleteCard = db.prepare('DELETE FROM card_profiles WHERE id = ?');
  const listCoverage = db.prepare('SELECT id, details, name FROM coverage ORDER BY rowid DESC');
  const insertCoverage = db.prepare('INSERT INTO coverage VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING');
  const updateCoverage = db.prepare('UPDATE coverage SET details = json_patch(details, ?) WHERE id = ? RETURNING id, details, name');
  const getCoverageForReceipt = db.prepare(`
    SELECT id, details, name FROM coverage WHERE json_extract(details, '$.sourceReceiptId') = ?
  `);
  const unlinkCoverageReceipt = db.prepare(`
    UPDATE coverage SET details = json_remove(details, '$.sourceReceiptId')
    WHERE json_extract(details, '$.sourceReceiptId') = ?
  `);
  const getCoverageFile = db.prepare('SELECT name, type, content FROM coverage WHERE id = ?');
  const getSettings = db.prepare('SELECT details FROM app_settings WHERE id = 1');
  const updateSettings = db.prepare(`
    INSERT INTO app_settings VALUES (1, ?)
    ON CONFLICT(id) DO UPDATE SET details = json_patch(app_settings.details, excluded.details)
    RETURNING details
  `);
  const dismissedAttention = db.prepare('SELECT key FROM dismissed_attention');
  const dismissAttention = db.prepare('INSERT OR IGNORE INTO dismissed_attention SELECT value FROM json_each(?)');
  const readRefunds = db.prepare('SELECT id, details FROM refunds ORDER BY rowid');
  const getRefund = db.prepare('SELECT details FROM refunds WHERE id = ?');
  const writeRefund = db.prepare('INSERT INTO refunds VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET details = excluded.details');
  const removeRefund = db.prepare('DELETE FROM refunds WHERE id = ?');

  function listRefunds() {
    return readRefunds.all().map(({ id, details }) => ({ id, ...JSON.parse(details) }));
  }

  function importRefund(event) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const records = listRefunds();
      const duplicate = records.find(record => record.events.some(previous => previous.id === event.id));
      if (duplicate) {
        db.exec('COMMIT');
        return { id: duplicate.id, added: false };
      }
      const keys = new Set(event.keys);
      const matching = records.filter(record => record.events.some(previous => previous.keys.some(key => keys.has(key))));
      const id = matching[0]?.id || randomUUID();
      const events = [...matching.flatMap(record => record.events), event];
      const overrides = Object.assign({}, ...matching.map(record => record.overrides));
      writeRefund.run(id, JSON.stringify({ events, overrides }));
      for (const record of matching.slice(1)) removeRefund.run(record.id);
      db.exec('COMMIT');
      return { id, added: true };
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  const etag = revision => `"${revision}"`;
  return {
    ...backupStorage(db),
    listCards() {
      return allCards.all();
    },
    addCard(profile) {
      const { issuer, issuerName, product, name, last4 } = profile;
      const id = randomUUID();
      if (insertCard.run(id, issuer, issuerName, product, name, last4).changes) return id;
    },
    deleteCard(id) {
      return deleteCard.run(id).changes > 0;
    },
    listRefunds,
    importRefund,
    updateRefund(id, changes) {
      const row = getRefund.get(id);
      if (!row) return false;
      const record = JSON.parse(row.details);
      writeRefund.run(id, JSON.stringify({ ...record, overrides: { ...record.overrides, ...changes } }));
      return true;
    },
    getGmailConnection() {
      return db.prepare('SELECT encrypted FROM gmail_connection WHERE id = 1').get()?.encrypted;
    },
    saveGmailConnection(encrypted) {
      db.prepare('INSERT OR REPLACE INTO gmail_connection (id, encrypted) VALUES (1, ?)').run(encrypted);
    },
    clearGmailConnection() {
      db.prepare('DELETE FROM gmail_connection WHERE id = 1').run();
    },
    getGmailAutoConnection() {
      return db.prepare('SELECT encrypted FROM gmail_auto_connection WHERE id = 1').get()?.encrypted;
    },
    saveGmailAutoConnection(encrypted) {
      db.prepare('INSERT OR REPLACE INTO gmail_auto_connection VALUES (1, ?)').run(encrypted);
    },
    clearGmailAutoConnection() {
      db.prepare('DELETE FROM gmail_auto_connection WHERE id = 1').run();
    },
    hasGmailAutoProcessed(digest) {
      return Boolean(db.prepare('SELECT 1 FROM gmail_auto_processed WHERE digest = ?').get(digest));
    },
    recordGmailAutoProcessed(digest) {
      db.prepare('INSERT OR IGNORE INTO gmail_auto_processed VALUES (?)').run(digest);
    },
    listDismissedAttention() {
      return dismissedAttention.all().map(row => row.key);
    },
    dismissAttention(keys) {
      dismissAttention.run(JSON.stringify(keys));
    },
    getSettings() {
      return JSON.parse(getSettings.get()?.details || '{}');
    },
    updateSettings(changes) {
      return JSON.parse(updateSettings.get(JSON.stringify(changes)).details);
    },
    getPurchases() {
      const { records, revision } = readPurchases.get();
      return { records, etag: etag(revision) };
    },
    savePurchases(records, ifMatch) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const { revision, records: previous } = readPurchases.get();
        const current = etag(revision);
        if (ifMatch && ifMatch !== '*' && !ifMatch.split(',').map(value => value.trim()).includes(current)) {
          db.exec('ROLLBACK');
          return { conflict: true, etag: current };
        }
        const previousPurchases = JSON.parse(previous);
        const nextPurchases = JSON.parse(records);
        const previousReceipts = new Set(previousPurchases.flatMap(purchase => [purchase.receiptImageId, purchase.receiptEmailId]));
        const missing = nextPurchases.some(purchase => [purchase.receiptImageId, purchase.receiptEmailId]
          .some(id => id && !previousReceipts.has(id) && !imageExists.get(id)));
        if (missing) {
          db.exec('ROLLBACK');
          return { missingReceipt: true };
        }
        writePurchases.run(records);
        const remaining = new Set(nextPurchases.map(purchase => purchase.id));
        for (const purchase of previousPurchases) {
          if (remaining.has(purchase.id)) continue;
          for (const id of [purchase.receiptImageId, purchase.receiptEmailId]) {
            if (id) deleteUnlinkedImage.run(id);
          }
        }
        db.exec('COMMIT');
        return { etag: etag(revision + 1) };
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    listImages() {
      return allImages.all().map(({ review, ...entry }) => ({ ...entry, review: review === null ? null : JSON.parse(review) }));
    },
    addImage(name, type, content, review = null) {
      const id = randomUUID();
      const createdAt = new Date().toISOString();
      insertImage.run(id, name, type, createdAt, content, review === null ? null : JSON.stringify(review));
      return { id, name, type, createdAt, review };
    },
    hasEmailDownload(id) {
      return Boolean(findEmailDownload.get(id));
    },
    recordEmailDownload(id) {
      return Boolean(markEmailDownload.run(id).changes);
    },
    importEmailReceipt(id, name, content, review, purchase, { allowReimport = false } = {}) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const firstImport = markLocalEmailImport.run(id).changes;
        const canImport = firstImport || allowReimport;
        if (canImport && sameEmail.get(id, content)) {
          db.exec('COMMIT');
          return 'duplicate';
        }
        const purchases = purchase ? JSON.parse(readPurchases.get().records) : [];
        const possibleDuplicate = purchase && purchases.some(existing =>
          existing.date === purchase.date && existing.cents === purchase.cents &&
          existing.store.trim().toLowerCase().replace(/\s+/g, ' ') === purchase.store.toLowerCase().replace(/\s+/g, ' '));
        const metadata = possibleDuplicate ? { ...review, possibleDuplicate: true } : review;
        const imported = canImport && insertImageOnce.run(id, name, 'message/rfc822', new Date().toISOString(), content, JSON.stringify(metadata)).changes;
        const receipt = purchase && !possibleDuplicate && findPendingImage.get(id);
        if (receipt) {
          const record = { ...purchase, addedAt: receipt.createdAt, receiptEmailId: id };
          writePurchases.run(JSON.stringify([record, ...purchases]));
        }
        db.exec('COMMIT');
        if (receipt) return 'purchase';
        if (imported) return possibleDuplicate ? 'possible-duplicate' : 'receipt';
        return 'duplicate';
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    updateImageReview(id, review) {
      const saved = updateImageReview.get(JSON.stringify(review), id);
      if (saved) return JSON.parse(saved.review);
    },
    cacheImageReview(id, review) {
      return Boolean(cacheImageReview.run(JSON.stringify(review), id).changes);
    },
    getImage(id) {
      return getImage.get(id);
    },
    getImageCreatedAt(id) {
      return imageCreatedAt.get(id)?.createdAt;
    },
    deleteUnlinkedImage(id) {
      return Boolean(deleteUnlinkedImage.run(id).changes);
    },
    deleteReceipt(id) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const image = imageCreatedAt.get(id);
        if (!image) {
          db.exec('ROLLBACK');
          return null;
        }
        const purchases = JSON.parse(readPurchases.get().records);
        let purchasesChanged = false;
        for (const purchase of purchases) {
          if (purchase.receiptImageId === id) {
            purchase.addedAt ||= image.createdAt;
            delete purchase.receiptImageId;
            delete purchase.receiptFileType;
            purchasesChanged = true;
          }
          if (purchase.receiptEmailId === id) {
            delete purchase.receiptEmailId;
            purchasesChanged = true;
          }
        }
        if (purchasesChanged) writePurchases.run(JSON.stringify(purchases));
        const coverageChanged = Boolean(unlinkCoverageReceipt.run(id).changes);
        deleteImage.run(id);
        db.exec('COMMIT');
        return { linksChanged: purchasesChanged || coverageChanged };
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    listPolicyDocuments() {
      return allPolicies.all();
    },
    addPolicyDocument(name, content) {
      const id = randomUUID();
      insertPolicy.run(id, name, content);
      return { id, name };
    },
    getPolicyDocument(id) {
      return getPolicy.get(id);
    },
    listCoverage() {
      return listCoverage.all().map(({ id, details, name }) => ({ ...JSON.parse(details), id, name }));
    },
    getCoverageForReceipt(receiptId) {
      const row = getCoverageForReceipt.get(receiptId);
      if (row) return { ...JSON.parse(row.details), id: row.id, name: row.name };
    },
    addCoverage(details, name, type, content) {
      const id = randomUUID();
      const result = insertCoverage.run(id, JSON.stringify(details), name, type, content);
      if (!result.changes) {
        const existing = details.sourceReceiptId && this.getCoverageForReceipt(details.sourceReceiptId);
        if (existing) return existing;
        throw new Error('A coverage record already exists.');
      }
      return { ...details, id, name };
    },
    updateCoverage(id, details) {
      const saved = updateCoverage.get(JSON.stringify(details), id);
      if (saved) return { ...JSON.parse(saved.details), id: saved.id, name: saved.name };
    },
    getCoverageFile(id) {
      return getCoverageFile.get(id);
    },
    listBudgets() {
      return Object.fromEntries(db.prepare('SELECT period, details FROM budgets').all().map(row => [row.period, JSON.parse(row.details)]));
    },
    listCustomCategories() {
      return db.prepare('SELECT name FROM custom_categories ORDER BY rowid').all().map(row => row.name);
    },
    addCustomCategory(name) {
      return db.prepare('INSERT OR IGNORE INTO custom_categories VALUES (?, ?)').run(name.toLowerCase(), name).changes > 0;
    },
    saveBudget(period, details) {
      db.prepare('INSERT INTO budgets VALUES (?, ?) ON CONFLICT(period) DO UPDATE SET details = excluded.details').run(period, JSON.stringify(details));
    },
    deleteBudget(period) {
      db.prepare('DELETE FROM budgets WHERE period = ?').run(period);
    },
    close() {
      db.close();
    }
  };
}
