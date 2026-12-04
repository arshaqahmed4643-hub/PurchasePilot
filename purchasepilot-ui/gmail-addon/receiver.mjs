import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { bodyBytes, json } from '../api.mjs';
import { emailLimit, gmailReceiptName, validGmailToken } from '../gmail-import.mjs';
import { parseEmail } from '../email.mjs';

const digest = value => createHash('sha256').update(value).digest();
const auth = token => digest('Bearer ' + token);
const pairDuration = 10 * 60_000;
const receiptDuration = 7 * 24 * 60 * 60_000;

function createReceiver(databaseFile, { uploadToken, pullToken, addonToken, encryptionToken }) {
  const hosted = addonToken !== undefined;
  const key = digest('PurchasePilot Gmail queue encryption:' + (hosted ? encryptionToken : pullToken));
  const db = new DatabaseSync(databaseFile);
  db.exec(`
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS gmail_links (
      id TEXT PRIMARY KEY, upload BLOB UNIQUE NOT NULL, pull BLOB UNIQUE,
      code BLOB UNIQUE NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS gmail_queued_receipts (
      link TEXT NOT NULL, id TEXT NOT NULL, nonce BLOB NOT NULL, tag BLOB NOT NULL,
      payload BLOB NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY (link, id)
    );
    CREATE INDEX IF NOT EXISTS gmail_receipt_expiry ON gmail_queued_receipts(expires);
    CREATE TABLE IF NOT EXISTS gmail_delivered_receipts (
      link TEXT NOT NULL, id TEXT NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY (link, id)
    );
    CREATE INDEX IF NOT EXISTS gmail_delivered_expiry ON gmail_delivered_receipts(expires);
  `);
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'gmail_queue'").get()) {
    db.exec(`BEGIN IMMEDIATE;
      INSERT OR IGNORE INTO gmail_queued_receipts SELECT '', id, nonce, tag, payload, 0 FROM gmail_queue;
      DROP TABLE gmail_queue;
      COMMIT;`);
  }
  const pruneLinks = db.prepare('DELETE FROM gmail_links WHERE expires < ? AND pull IS NULL');
  const pruneReceipts = db.prepare('DELETE FROM gmail_queued_receipts WHERE expires > 0 AND expires < ?');
  const insertLink = db.prepare(`
    INSERT INTO gmail_links (id, upload, code, expires) SELECT ?, ?, ?, ?
    WHERE (SELECT count(*) FROM gmail_links) < 1000
  `);
  const claim = db.prepare(`
    UPDATE gmail_links SET pull = ? WHERE code = ? AND expires >= ? AND (pull IS NULL OR pull = ?)
    RETURNING id
  `);
  const byUpload = db.prepare('SELECT id, pull FROM gmail_links WHERE upload = ?');
  const byPull = db.prepare('SELECT id FROM gmail_links WHERE pull = ?');
  const deleteLink = db.prepare('DELETE FROM gmail_links WHERE id = ?');
  const deleteLinkReceipts = db.prepare('DELETE FROM gmail_queued_receipts WHERE link = ?');
  const deleteLinkDeliveries = db.prepare('DELETE FROM gmail_delivered_receipts WHERE link = ?');
  const pruneDeliveries = db.prepare('DELETE FROM gmail_delivered_receipts WHERE expires < ?');
  const delivered = db.prepare('SELECT 1 FROM gmail_delivered_receipts WHERE link = ? AND id = ?');
  const recordDelivery = db.prepare(`INSERT OR IGNORE INTO gmail_delivered_receipts (link, id, expires)
    SELECT link, id, ? FROM gmail_queued_receipts WHERE link = ? AND id = ?`);
  const find = db.prepare('SELECT 1 FROM gmail_queued_receipts WHERE link = ? AND id = ?');
  const next = db.prepare('SELECT * FROM gmail_queued_receipts WHERE link = ? ORDER BY rowid LIMIT 1');
  const remove = db.prepare('DELETE FROM gmail_queued_receipts WHERE link = ? AND id = ?');
  const insert = db.prepare(`
    INSERT INTO gmail_queued_receipts (link, id, nonce, tag, payload, expires)
    SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT count(*) FROM gmail_queued_receipts WHERE link = ?) < 32
      AND (SELECT COALESCE(sum(length(payload)), 0) FROM gmail_queued_receipts WHERE link = ?) + ? <= 48 * 1024 * 1024
      AND (SELECT COALESCE(sum(length(payload)), 0) FROM gmail_queued_receipts) + ? <= 512 * 1024 * 1024
      AND NOT EXISTS (SELECT 1 FROM gmail_delivered_receipts WHERE link = ? AND id = ?)
    ON CONFLICT DO NOTHING
  `);
  const configuredAuth = hosted ? auth(addonToken) : undefined;
  const legacyUpload = hosted ? undefined : auth(uploadToken);
  const legacyPull = hosted ? undefined : auth(pullToken);

  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const credential = digest(req.headers.authorization || '');
    const now = Date.now();
    const pairing = hosted && req.url === '/gmail/connections';
    const redeem = hosted && req.method === 'POST' && req.url === '/gmail/connections/claim';
    const enqueue = req.method === 'POST' && req.url === '/gmail/receipts';
    const pull = req.method === 'GET' && req.url === '/gmail/receipts/next';
    const ack = req.method === 'DELETE' && /^\/gmail\/receipts\/([a-f\d]{64})$/.exec(req.url);
    try {
      if (pairing && req.method === 'POST') {
        if (!timingSafeEqual(credential, configuredAuth)) return json(res, 401, { error: 'Invalid add-on token.' });
        pruneLinks.run(now);
        const token = randomBytes(32).toString('base64url');
        const code = randomBytes(16).toString('base64url');
        if (!insertLink.run(randomUUID(), auth(token), digest(code), now + pairDuration).changes) {
          return json(res, 429, { error: 'The connector cannot start another connection right now.' });
        }
        return json(res, 201, { token, code, expires: now + pairDuration });
      }
      if (redeem) {
        let details;
        try { details = JSON.parse((await bodyBytes(req, 1024)).toString('utf8')); }
        catch (error) { return json(res, error.status || 400, { error: 'Invalid pairing request.' }); }
        if (!/^[A-Za-z0-9_-]{22}$/.test(details?.code || '') || !validGmailToken(details?.token)) {
          return json(res, 400, { error: 'Invalid pairing request.' });
        }
        const token = auth(details.token);
        if (!claim.get(token, digest(details.code), now, token)) {
          return json(res, 409, { error: 'That code has expired or already been used.' });
        }
        return res.writeHead(204).end();
      }
      if (pairing && req.method === 'GET') {
        const connection = byUpload.get(credential);
        return connection
          ? json(res, 200, { connected: Boolean(connection.pull) })
          : json(res, 401, { error: 'Connection expired or disconnected.' });
      }
      const disconnect = pairing && req.method === 'DELETE';
      if (!enqueue && !pull && !ack && !disconnect) return json(res, 404, { error: 'Not found.' });
      const connection = hosted ? (enqueue ? byUpload : byPull).get(credential) : undefined;
      if (hosted ? !connection : !timingSafeEqual(credential, enqueue ? legacyUpload : legacyPull)) {
        req.resume();
        return json(res, 401, { error: 'Invalid connector token.' });
      }
      if (hosted && enqueue && !connection.pull) {
        req.resume();
        return json(res, 409, { error: 'Pair the add-on with PurchasePilot first.' });
      }
      const link = connection?.id || '';
      const aad = id => Buffer.from(link + id);
      if (disconnect) {
        db.exec('BEGIN IMMEDIATE');
        try {
          deleteLinkReceipts.run(link);
          deleteLinkDeliveries.run(link);
          deleteLink.run(link);
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
        return res.writeHead(204).end();
      }
      if (hosted) pruneReceipts.run(now);
      pruneDeliveries.run(now);
      if (ack) {
        db.exec('BEGIN IMMEDIATE');
        try {
          recordDelivery.run(now + receiptDuration, link, ack[1]);
          remove.run(link, ack[1]);
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
        return res.writeHead(204).end();
      }
      if (pull) {
        const receipt = next.get(link);
        if (!receipt) return res.writeHead(204).end();
        const decipher = createDecipheriv('aes-256-gcm', key, receipt.nonce);
        decipher.setAAD(aad(receipt.id));
        decipher.setAuthTag(receipt.tag);
        const data = Buffer.concat([decipher.update(receipt.payload), decipher.final()]);
        return res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': data.length,
          'X-Receipt-Id': receipt.id,
        }).end(data);
      }
      if (req.headers['content-type']?.toLowerCase() !== 'message/rfc822') {
        req.resume();
        return json(res, 415, { error: 'Send an original Gmail message as message/rfc822.' });
      }
      const name = gmailReceiptName(req.headers['x-receipt-name']);
      const raw = await bodyBytes(req, emailLimit);
      const id = digest(raw).toString('hex');
      if (delivered.get(link, id)) return json(res, 200, { imported: true });
      if (find.get(link, id)) return json(res, 200, { queued: true });
      try { await parseEmail(raw); }
      catch { return json(res, 400, { error: 'Could not read the original email.' }); }
      if (hosted && !byUpload.get(credential)) return json(res, 401, { error: 'Connection disconnected.' });
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(aad(id));
      const payload = Buffer.concat([cipher.update(encodeURIComponent(name) + '\n'), cipher.update(raw), cipher.final()]);
      if (insert.run(link, id, nonce, cipher.getAuthTag(), payload, hosted ? now + receiptDuration : 0,
        link, link, payload.length, payload.length, link, id).changes) return json(res, 202, { queued: true });
      if (delivered.get(link, id)) return json(res, 200, { imported: true });
      if (find.get(link, id)) return json(res, 200, { queued: true });
      return json(res, 429, { error: 'The import queue is full.' });
    } catch (error) {
      if (!res.headersSent) json(res, error.status || 500, { error: 'Could not process the receipt.' });
    }
  });
  server.once('close', () => db.close());
  return server;
}

export function createGmailReceiver(databaseFile, uploadToken, pullToken) {
  if (!validGmailToken(uploadToken) || !validGmailToken(pullToken) || uploadToken === pullToken) {
    throw new Error('Set different random Gmail upload and download tokens.');
  }
  return createReceiver(databaseFile, { uploadToken, pullToken });
}

export function createHostedGmailReceiver(databaseFile, addonToken, encryptionToken) {
  if (!validGmailToken(addonToken) || !validGmailToken(encryptionToken) || addonToken === encryptionToken) {
    throw new Error('Set different random add-on and queue encryption tokens.');
  }
  return createReceiver(databaseFile, { addonToken, encryptionToken });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const database = process.env.PURCHASEPILOT_GMAIL_QUEUE_DB;
  if (!database) throw new Error('Set PURCHASEPILOT_GMAIL_QUEUE_DB to a persistent private queue file.');
  const server = process.env.PURCHASEPILOT_GMAIL_ADDON_TOKEN
    ? createHostedGmailReceiver(database, process.env.PURCHASEPILOT_GMAIL_ADDON_TOKEN, process.env.PURCHASEPILOT_GMAIL_ENCRYPTION_KEY)
    : createGmailReceiver(database, process.env.PURCHASEPILOT_IMPORT_TOKEN, process.env.PURCHASEPILOT_GMAIL_PULL_TOKEN);
  server.listen(Number(process.env.PURCHASEPILOT_GMAIL_PORT || 4180), '127.0.0.1', () => {
    console.log('Gmail receipt queue ready on 127.0.0.1:' + server.address().port);
  });
}
