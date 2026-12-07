import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { getDocumentProxy } from 'unpdf';
import { startServer } from '../server.mjs';
import { openStorage } from '../storage.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1Z8AAAAASUVORK5CYII=', 'base64');

function receiptPdf() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset.toString().padStart(10, '0') + ' 00000 n \n';
  });
  const xref = pdf.length;
  return Buffer.from(pdf + 'xref\n0 4\n0000000000 65535 f \n' + offsets.join('') +
    `trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

async function account(base, username) {
  const password = randomUUID();
  const registration = await fetch(base + '/api/account/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username, password, passwordConfirmation: password,
      firstName: 'Backup', lastName: 'Test', email: username + '@example.test',
    }),
  });
  assert.equal(registration.status, 200);
  const headers = { cookie: registration.headers.get('set-cookie').split(';')[0], 'X-PurchasePilot-Account': username };
  const send = (path, options) => fetch(base + path, { ...options, headers: { ...headers, ...options?.headers } });
  const review = async body => {
    const response = await send('/api/backup/preview', { method: 'POST', body });
    assert.equal(response.status, 200, response.ok ? undefined : await response.text());
    return response.json();
  };
  return {
    headers, send, review,
    restore(body, token, replace = false) {
      return send('/api/backup', {
        method: 'POST', body,
        headers: { 'X-Backup-Review': token, 'X-Backup-Replace': replace ? 'yes' : 'no' },
      });
    },
  };
}

async function app(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'purchasepilot-backup-'));
  const server = await startServer({ port: 0, dataDir });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    rmSync(dataDir, { recursive: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const source = await account(base, 'backup-source');
  const target = await account(base, 'backup-target');
  return { base, source, target, dataDir, targetDir: join(dataDir, 'users', '2') };
}

test('restores one account into another and serves the restored receipt files', async t => {
  const { base, source, target, dataDir, targetDir } = await app(t);
  const pdf = receiptPdf();
  const store = openStorage(dataDir);
  const photo = store.addImage('checkout.png', 'image/png', png);
  const document = store.addImage('order.pdf', 'application/pdf', pdf, { item: 'Desk' });
  const email = Buffer.from('From: store@example.test\r\nSubject: Order receipt\r\n\r\nTotal: $50.00');
  const originalEmail = store.addImage('order.eml', 'message/rfc822', email);
  const policy = store.addPolicyDocument('Policy.pdf', pdf);
  const purchase = {
    id: randomUUID(), item: 'Desk', store: 'Test Shop', cents: 5000, date: '2026-06-01',
    warrantyEnd: '2027-06-01', category: 'Office', notes: 'Private note', payment: '', returned: false,
    receiptImageId: document.id, receiptFileType: document.type, receiptEmailId: originalEmail.id, policyDocumentIds: [policy.id],
    addedAt: document.createdAt,
  };
  store.addCustomCategory('Office');
  store.savePurchases(JSON.stringify([purchase]));
  const plan = store.addCoverage({ plan: 'One-year warranty', purchaseId: purchase.id, sourceReceiptId: document.id },
    document.name, document.type, pdf);
  const refund = store.importRefund({ id: 'test-event', keys: [], status: 'pending', topic: 'Partial refund', refundCents: 500 });
  store.updateRefund(refund.id, { purchaseId: purchase.id, cents: null });
  store.saveBudget('monthly', { limit: 10000, categories: { Office: 10000 } });
  store.updateSettings({ textSize: 'large', defaultCategory: 'Office' });
  store.dismissAttention(['refund:test-event']);
  store.saveGmailConnection(Buffer.from('source-only-token'));
  store.close();
  const targetStore = openStorage(targetDir);
  targetStore.saveGmailConnection(Buffer.from('target-only-token'));
  targetStore.close();

  assert.equal((await fetch(base + '/api/backup')).status, 401);
  assert.equal((await source.send('/api/backup', { headers: { 'X-PurchasePilot-Account': 'backup-target' } })).status, 401);
  const downloaded = await source.send('/api/backup');
  assert.equal(downloaded.status, 200);
  assert.match(downloaded.headers.get('content-disposition'), /attachment/);
  const backup = await downloaded.text();
  assert.doesNotMatch(backup, /backup-source|source-only-token|gmail_connection|remembered_sessions/);
  assert.deepEqual(await (await source.send('/api/purchases/export')).json(), [purchase]);
  const { createdAt, token, ...counts } = await target.review(backup);
  assert.ok(Date.parse(createdAt));
  assert.deepEqual(counts, {
    replacesData: false, purchases: 1, photos: 1, receiptPdfs: 1, receiptEmails: 1, policies: 1,
    warranties: 1, refunds: 1, budgets: 1, preferences: 2, categories: 1, reminders: 1,
  });
  assert.equal((await source.restore(backup, token, true)).status, 409);
  const restored = await target.restore(backup, token);
  assert.equal(restored.status, 200, restored.ok ? undefined : await restored.text());
  assert.deepEqual(await (await target.send('/api/purchases')).json(), [purchase]);
  assert.equal((await (await target.send('/api/account/session')).json()).username, 'backup-target');
  assert.equal((await (await target.send('/api/settings')).json()).textSize, 'large');
  assert.equal((await (await target.send('/api/refunds')).json())[0].purchaseOverride, purchase.id);
  assert.deepEqual(await (await target.send('/api/budgets')).json(), { monthly: { limit: 10000, categories: { Office: 10000 } } });
  assert.equal((await (await target.send('/api/coverage')).json())[0].sourceReceiptId, document.id);

  const files = [
    [`/api/receipts/${photo.id}/image`, 'image/png', png],
    [`/api/receipts/${document.id}/pdf`, 'application/pdf', pdf],
    [`/api/receipts/${originalEmail.id}/image`, 'message/rfc822', email],
    [`/api/policy-documents/${policy.id}/pdf`, 'application/pdf', pdf],
    [`/api/coverage/${plan.id}/file`, 'application/pdf', pdf],
  ];
  for (const [path, type, bytes] of files) {
    const response = await target.send(path);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get('content-type'), type);
    const restoredBytes = await response.arrayBuffer();
    assert.deepEqual(Buffer.from(restoredBytes), bytes);
    if (type === 'application/pdf') {
      const opened = await getDocumentProxy(new Uint8Array(restoredBytes));
      try { assert.equal((await opened.getPage(1)).pageNumber, 1); }
      finally { await opened.cleanup(); }
    }
  }
  const reopened = openStorage(targetDir);
  try {
    assert.equal(Buffer.from(reopened.getGmailConnection()).toString(), 'target-only-token');
    assert.deepEqual(reopened.listDismissedAttention(), ['refund:test-event']);
  } finally {
    reopened.close();
  }
});

test('requires a current preview and confirmation, and rolls back an interrupted or failed restore', async t => {
  const { base, source, target, dataDir, targetDir } = await app(t);
  const sourceStore = openStorage(dataDir);
  sourceStore.updateSettings({ textSize: 'large' });
  sourceStore.addImage('receipt.png', 'image/png', png);
  sourceStore.close();
  const targetStore = openStorage(targetDir);
  targetStore.updateSettings({ textSize: 'extra-large' });
  const original = targetStore.addImage('original.png', 'image/png', png);
  targetStore.close();
  const backup = await (await source.send('/api/backup')).text();
  const corrupt = JSON.parse(backup);
  corrupt.data.receipt_images[0].sha256 = 'incorrect';
  assert.equal((await target.send('/api/backup/preview', { method: 'POST', body: JSON.stringify(corrupt) })).status, 400);
  const preview = await target.review(backup);
  assert.equal((await target.restore(JSON.stringify(corrupt), preview.token, true)).status, 400);
  assert.equal(preview.replacesData, true);
  assert.equal((await target.restore(backup, preview.token)).status, 409);
  assert.equal((await target.restore(backup + ' ', preview.token, true)).status, 409);

  const db = new DatabaseSync(join(targetDir, 'purchases.sqlite'));
  try {
    db.exec(`CREATE TRIGGER fail_restore BEFORE INSERT ON receipt_images BEGIN
      SELECT RAISE(ABORT, 'simulated insert failure');
    END;`);
    const { token } = await target.review(backup);
    // A disconnected request with an incomplete body must never reach the restore transaction.
    await new Promise(resolve => {
      const req = request(base + '/api/backup', {
        method: 'POST',
        headers: { ...target.headers, 'Content-Length': Buffer.byteLength(backup), 'X-Backup-Review': token, 'X-Backup-Replace': 'yes' },
      });
      req.on('error', resolve);
      req.write(backup.slice(0, 100), () => req.destroy(new Error('upload interrupted')));
    });
    const log = t.mock.method(console, 'error', () => {});
    try {
      const failed = await target.restore(backup, token, true);
      assert.equal(failed.status, 500);
      assert.match(String(log.mock.calls[0]?.arguments[0]), /simulated insert failure/);
    } finally {
      log.mock.restore();
    }
    assert.equal((await (await target.send('/api/settings')).json()).textSize, 'extra-large');
    assert.deepEqual(Buffer.from(await (await target.send(`/api/receipts/${original.id}/image`)).arrayBuffer()), png);

    db.exec('DROP TRIGGER fail_restore');
    const stale = await target.review(backup);
    db.prepare('INSERT INTO dismissed_attention VALUES (?)').run('receipt:changed');
    assert.equal((await target.restore(backup, stale.token, true)).status, 409);
    const current = await target.review(backup);
    assert.equal((await target.restore(backup, current.token, true)).status, 200);
    assert.equal((await (await target.send('/api/settings')).json()).textSize, 'large');
    assert.equal((await target.send(`/api/receipts/${original.id}/image`)).status, 404);
  } finally {
    db.close();
  }
});
