import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { handleApi } from '../api.mjs';
import { openStorage } from '../storage.mjs';
import { linkRefunds, purchaseSpending, refundAction } from '../dist/refund-model.js';

function mail(subject, messageId, day, content) {
  return [
    'From: Example Store Support <support@example.test>',
    'To: Buyer <buyer@example.test>',
    'Date: ' + day + ' Jun 2026 14:00:00 +0000',
    'Message-ID: <' + messageId + '@example.test>',
    'In-Reply-To: <case@example.test>',
    'Content-Type: text/plain; charset=UTF-8',
    'Subject: ' + subject, '', content,
  ].join('\r\n');
}

async function request(storage, method, path, body, type) {
  const req = Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {
    method, headers: { 'content-type': type, 'x-receipt-name': 'message.eml' },
  });
  let result;
  await handleApi(req, {
    writeHead(status) { result = { status }; return this; },
    end(data) { result.body = JSON.parse(data); },
  }, storage, path);
  return result;
}

test('imports a sparse request and subsequent refund updates as one record', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'purchasepilot-refunds-'));
  const storage = openStorage(dir);
  t.after(() => { storage.close(); rmSync(dir, { recursive: true }); });
  const receipt = '/api/receipts';
  const refunds = '/api/refunds';
  const upload = (body, path = refunds) => request(storage, 'POST', path, body, 'message/rfc822');
  const list = async () => (await request(storage, 'GET', refunds)).body;

  const acknowledgement = mail('Requesting Refund for Unwanted Charge - [Automated reply: We got your message]',
    'ack', '01', 'Thanks for contacting us. We have received your refund request and will reply soon.');
  const progress = mail('Re: Requesting Refund for Unwanted Charge', 'pending', '02',
    'We’ll get started on a refund for you. You should see this refund in 5–10 business days on the same card you used to make the purchase. If you don’t see your refund after 10 days, contact your card provider.');
  const started = await upload(progress, receipt);
  assert.equal(started.status, 201);
  assert.equal(started.body.refundId, (await upload(acknowledgement)).body.refundId);
  assert.equal((await upload(progress)).status, 200);
  const [active] = await list();
  assert.equal((await list()).length, 1);
  assert.equal(active.status, 'pending');
  assert.equal(active.requestedOn, '2026-06-01');
  assert.equal(active.initiatedOn, '2026-06-02');
  assert.equal(active.expectedFrom, '2026-06-09');
  assert.equal(active.expectedBy, '2026-06-16');
  assert.equal(active.cents, undefined);
  assert.equal(refundAction(active, '2026-06-16'), '');
  assert.match(refundAction(active, '2026-06-17'), /contact your card provider/);
  assert.equal(storage.listImages().length, 0);

  const refundPath = refunds + '/' + active.id;
  const edit = changes => request(storage, 'PATCH', refundPath, JSON.stringify(changes), 'application/json');
  assert.equal((await edit({ expectedBy: '2026-06-03' })).status, 400);
  const filled = (await edit({
    cents: 1799, item: 'Annual subscription', merchant: 'Example Store',
    requestedOn: '2026-05-31', initiatedOn: '2026-06-02', expectedFrom: '2026-06-08', expectedBy: '2026-06-15',
  })).body[0];
  assert.deepEqual([filled.status, filled.cents, filled.item, filled.merchant, filled.requestedOn, filled.expectedFrom, filled.expectedBy],
    ['pending', 1799, 'Annual subscription', 'Example Store', '2026-05-31', '2026-06-08', '2026-06-15']);
  const confirmation = mail('Refund update', 'received', '16',
    'Your refund of $24.99 has been credited to your card. We appreciate your patience.');
  assert.equal((await upload(confirmation)).body.refundId, active.id);
  const [complete] = await list();
  assert.equal(complete.status, 'received');
  assert.equal(complete.cents, 1799);
  assert.equal((await edit({ cents: null })).body[0].cents, 2499);
  assert.equal(complete.receivedOn, '2026-06-16');
  assert.equal(refundAction(complete, '2026-06-17'), '');
  assert.equal((await upload(mail('Order confirmation', 'receipt', '16',
    'Total: $24.99. Please see our return and refund policy.'), receipt)).body.type, 'message/rfc822');
});

test('flags immediate action and auto-matches only a distinct purchase', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'purchasepilot-refunds-'));
  const storage = openStorage(dir);
  t.after(() => { storage.close(); rmSync(dir, { recursive: true }); });
  const base = { id: 'first', item: 'USB microphone', store: 'Example Store', cents: 5000, date: '2026-06-01', category: 'Electronics' };
  const other = { ...base, id: 'second' };
  storage.savePurchases(JSON.stringify([base, other]));
  const message = mail('Your refund request', 'action', '16',
    'Please reply with your order number to complete your refund.\r\n\r\nItem: USB microphone\r\nCategory: Electronics\r\nPurchase date: 2026-06-01\r\nPurchase total: $50.00\r\nRefund amount: $20.00');
  const result = await request(storage, 'POST', '/api/refunds', message, 'message/rfc822');
  const url = '/api/refunds/' + result.body.refundId;
  const get = async () => (await request(storage, 'GET', '/api/refunds')).body;
  const [refund] = await get();
  assert.match(refundAction(refund), /Please reply with your order number/);
  assert.equal(refund.cents, 2000);
  assert.equal(refund.purchaseCents, 5000);
  assert.equal(linkRefunds([refund], [base, other])[0].purchase, undefined);
  assert.equal(linkRefunds([refund], [base])[0].purchase.id, base.id);
  assert.equal(linkRefunds([refund], [{ ...base, date: '2026-06-02' }])[0].purchase, undefined);
  assert.equal((await request(storage, 'PATCH', url, '{"purchaseId":"missing"}', 'application/json')).status, 400);
  const changes = JSON.stringify({ purchaseId: other.id, receivedOn: '2026-06-16', cents: 2000 });
  assert.equal((await request(storage, 'PATCH', url, changes, 'application/json')).status, 200);
  const [manual] = linkRefunds(await get(), [base, other]);
  assert.equal(manual.purchase.id, other.id);
  assert.equal(manual.status, 'received');
  assert.equal(purchaseSpending(other, manual.cents), 3000);
  assert.equal(purchaseSpending(other, other.cents), 0);
});
