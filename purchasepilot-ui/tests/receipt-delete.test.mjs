import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { handleApi } from '../api.mjs';
import { openStorage } from '../storage.mjs';

async function requestDelete(storage, id, suffix = '') {
  let response;
  await handleApi({ method: 'DELETE' }, {
    writeHead(status) { response = { status }; return this; },
    end(body) { response.body = JSON.parse(body); },
  }, storage, '/api/receipts/' + id + suffix);
  return response;
}

test('deleting a library attachment preserves its purchase and protection plan', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'purchasepilot-delete-'));
  const storage = openStorage(directory);
  t.after(() => {
    storage.close();
    rmSync(directory, { recursive: true });
  });
  const contents = Buffer.from('sample receipt');
  const pdf = storage.addImage('order.pdf', 'application/pdf', contents);
  const email = storage.addImage('order.eml', 'message/rfc822', contents);
  const pending = storage.addImage('other.png', 'image/png', contents);
  const purchase = { id: 'order', store: 'Example shop', cents: 5500 };
  const { etag } = storage.savePurchases(JSON.stringify([{
    ...purchase,
    receiptImageId: pdf.id,
    receiptFileType: pdf.type,
    receiptEmailId: email.id,
  }]));
  const plan = storage.addCoverage({ plan: 'Example protection plan', sourceReceiptId: email.id }, email.name, email.type, contents);

  assert.equal((await requestDelete(storage, pdf.id, '/unlinked')).status, 409);
  assert.deepEqual(await requestDelete(storage, pdf.id), { status: 200, body: { linksChanged: true } });
  assert.notEqual(storage.getPurchases().etag, etag);
  assert.deepEqual(JSON.parse(storage.getPurchases().records), [{
    ...purchase, addedAt: pdf.createdAt, receiptEmailId: email.id,
  }]);
  assert.equal(storage.getImage(pdf.id), undefined);

  assert.deepEqual(await requestDelete(storage, email.id), { status: 200, body: { linksChanged: true } });
  assert.deepEqual(JSON.parse(storage.getPurchases().records), [{ ...purchase, addedAt: pdf.createdAt }]);
  assert.deepEqual(storage.listCoverage(), [{ id: plan.id, name: email.name, plan: plan.plan }]);
  assert.deepEqual(Buffer.from(storage.getCoverageFile(plan.id).content), contents);
  assert.equal(storage.getImage(email.id), undefined);
  assert.equal((await requestDelete(storage, email.id)).status, 404);

  const savedVersion = storage.getPurchases().etag;
  assert.deepEqual(await requestDelete(storage, pending.id), { status: 200, body: { linksChanged: false } });
  assert.equal(storage.getPurchases().etag, savedVersion);
  assert.deepEqual(storage.listImages(), []);
});
