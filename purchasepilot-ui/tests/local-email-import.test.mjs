import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLocalEmailImport } from '../local-email-import.mjs';
import { openStorage } from '../storage.mjs';

test('imports complete email files only once and keeps the original after deletion', async t => {
  const data = await mkdtemp(join(tmpdir(), 'purchasepilot-local-email-'));
  const storage = openStorage(data);
  t.after(async () => {
    storage.close();
    await rm(data, { recursive: true });
  });
  const account = { id: 11 };
  let opened;
  const openFolder = async path => { opened = path; return ''; };
  let handle = createLocalEmailImport(data, openFolder);
  async function request(operation) {
    let response;
    await handle({ method: 'POST' }, {
      writeHead(status) { response = { status }; return this; },
      end(body) { response.result = JSON.parse(body); },
    }, '/api/email-import/' + operation, account, storage);
    assert.equal(response.status, 200);
    return response.result;
  }
  assert.equal((await request('scan')).imported, 0);
  assert.equal((await request('folder')).path, opened);
  const email = [
    'From: Test Store <orders@example.test>',
    'Subject: Order confirmation',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Grand total: $27.99',
  ].join('\r\n');
  const older = new Date(Date.now() - 5000);
  async function add(name, contents) {
    const path = join(opened, name);
    await writeFile(path, contents);
    await utimes(path, older, older);
    return path;
  }
  const original = await add('Order.eml', email);
  await add('download.eml.crdownload', email);
  await add('unreadable.eml', 'Missing headers');
  await writeFile(join(data, 'outside.eml'), email);
  assert.deepEqual(await request('scan'), { available: true, imported: 0, purchases: 0, unreadable: 0, pending: 2 });
  const imported = await request('scan');
  const [receipt] = storage.listImages();
  assert.deepEqual(imported, { available: true, imported: 1, reviewIds: [receipt.id], purchases: 0, unreadable: 1, pending: 0 });
  assert.equal(receipt.name, 'Order.eml');
  assert.equal(receipt.review.cents, 2799);
  assert.deepEqual(Buffer.from(storage.getImage(receipt.id).content), Buffer.from(email));
  assert.equal(await readFile(original, 'utf8'), email);

  assert.equal(storage.deleteUnlinkedImage(receipt.id), true);
  await add('Another name.eml', email);
  handle = createLocalEmailImport(data, openFolder);
  await request('scan');
  const repeated = await request('scan');
  assert.equal(repeated.imported, 0);
  assert.equal(repeated.duplicates, 1);
  assert.equal((await request('scan')).duplicates, undefined);
  assert.deepEqual(storage.listImages(), []);
});

test('automatically picks up Chrome email downloads for the selected local account', async t => {
  const data = await mkdtemp(join(tmpdir(), 'purchasepilot-gmail-shortcut-'));
  const storage = openStorage(data);
  t.after(async () => { storage.close(); await rm(data, { recursive: true }); });
  const downloads = join(data, 'Downloads');
  const folder = join(downloads, 'PurchasePilot Gmail Imports');
  await mkdir(folder, { recursive: true });
  const file = join(folder, 'Order.eml');
  await writeFile(file, 'From: Store <test@example.test>\r\nSubject: Order confirmation\r\n\r\nGrand total: $9.99');
  const older = new Date(Date.now() - 5000);
  await utimes(file, older, older);
  let owner;
  const gmailDemo = {
    downloads, extension: join(data, 'extension'),
    owner: () => owner, enable: ({ id }) => { owner ??= id; return owner === id; },
  };
  let handle = createLocalEmailImport(data, () => '', gmailDemo);
  async function request(operation, id) {
    let response;
    await handle({ method: 'POST' }, {
      writeHead(status) { response = { status }; return this; },
      end(body) { response.result = JSON.parse(body); },
    }, '/api/email-import/' + operation, { id }, storage);
    return response;
  }
  assert.equal((await request('scan', 1)).result.pending, 0);
  assert.equal((await request('gmail-shortcut', 1)).status, 200);
  assert.equal((await request('gmail-shortcut', 2)).status, 409);
  assert.equal((await request('scan', 2)).result.pending, 0);
  assert.equal((await request('scan', 1)).result.pending, 1);
  assert.equal((await request('scan', 1)).result.imported, 1);
  assert.equal(storage.listImages()[0].review.cents, 999);
  assert.equal(JSON.parse(storage.getPurchases().records).length, 0);
  const receipt = join(folder, 'Pizza receipt.eml');
  await writeFile(receipt, [
    'Received: from mail.example.test by gmail.example.test; Tue, 02 Dec 2025 20:06:00 -0500',
    'From: Pizzeria <orders@example.test>',
    'Subject: Your order from the pizzeria',
    '',
    'Item: Margherita pizza',
    'Order total: $20.50',
  ].join('\r\n'));
  await utimes(receipt, older, older);
  await request('scan', 1);
  assert.equal((await request('scan', 1)).result.purchases, 1);
  assert.equal((await request('scan', 1)).result.purchases, 0);
  const [saved] = JSON.parse(storage.getPurchases().records);
  assert.equal(saved.item, 'Margherita pizza');
  assert.equal(saved.purchaseDateSource, 'email-received');
  assert.equal(saved.category, 'Food');
  assert.equal(saved.cents, 2050);
  assert.ok(storage.getImage(saved.receiptEmailId));

  const venmo = join(folder, 'Venmo payment.eml');
  await writeFile(venmo, [
    'From: Venmo <notice@venmo.com>',
    'Subject: You paid Sample Recipient $5.00',
    '',
    'Date: November 3, 2025',
    'Note: Pizza',
    'Status: Completed',
  ].join('\r\n'));
  await utimes(venmo, older, older);
  await request('scan', 1);
  assert.equal((await request('scan', 1)).result.purchases, 1);
  const transfer = JSON.parse(storage.getPurchases().records).find(purchase => purchase.payment === 'Venmo');
  assert.deepEqual([transfer.store, transfer.cents, transfer.date, transfer.category], ['Sample Recipient', 500, '2025-11-03', 'Food']);

  const discover = await readFile(new URL('./fixtures/card-alerts/discover.eml', import.meta.url));
  async function download(name, bytes) {
    const path = join(folder, name);
    await writeFile(path, bytes);
    await utimes(path, older, older);
    await request('scan', 1);
    return (await request('scan', 1)).result;
  }
  assert.equal((await download('Discover.eml', discover)).purchases, 1);
  assert.equal((await download('Discover (1).eml', discover)).duplicates, 1);
  const separateEmail = Buffer.concat([Buffer.from('Message-ID: <same-details@example.test>\r\n'), discover]);
  assert.equal((await download('Another Discover alert.eml', separateEmail)).possibleDuplicates, 1);
  assert.equal((await request('scan', 1)).duplicates, undefined);
  const discoverPurchases = JSON.parse(storage.getPurchases().records).filter(purchase => purchase.store === 'BEST BUY');
  assert.equal(discoverPurchases.length, 1);
  assert.equal(discoverPurchases[0].cents, 124995);
  assert.ok(storage.listImages().some(receipt => receipt.review.possibleDuplicate));

  const secondAlert = Buffer.from(discover.toString().replace('BEST BUY #145', 'HARBOR MARKET'));
  const thirdAlert = Buffer.from(discover.toString().replace('BEST BUY #145', 'CORNER PHARMACY'));
  assert.equal((await download('Second alert.eml', secondAlert)).purchases, 1);
  const secondPurchase = JSON.parse(storage.getPurchases().records).find(purchase => purchase.store === 'HARBOR MARKET');
  const beforeDeletion = storage.getPurchases();
  const remaining = JSON.parse(beforeDeletion.records).filter(purchase => purchase.id !== discoverPurchases[0].id);
  assert.ok(storage.savePurchases(JSON.stringify(remaining), beforeDeletion.etag).etag);
  assert.equal(storage.getImage(discoverPurchases[0].receiptEmailId), undefined);
  assert.ok(storage.deleteReceipt(secondPurchase.receiptEmailId));
  handle = createLocalEmailImport(data, () => '', gmailDemo);
  await request('scan', 1);
  const afterDeletion = (await request('scan', 1)).result;
  assert.equal(afterDeletion.imported, 0);
  assert.equal(afterDeletion.purchases, 0);

  const thread = [discover, secondAlert, thirdAlert];
  for (const [index, alert] of thread.entries()) {
    const path = join(folder, 'Retried conversation (' + index + ').eml');
    await writeFile(path, alert);
    await utimes(path, older, older);
  }
  await request('scan', 1);
  const retried = (await request('scan', 1)).result;
  assert.equal(retried.duplicates, undefined);
  assert.equal(retried.purchases, 2);
  assert.equal(retried.imported, 1);
  assert.equal(retried.possibleDuplicates, 1);
  assert.deepEqual(retried.reviewIds, [secondPurchase.receiptEmailId]);
  assert.ok(storage.getImage(discoverPurchases[0].receiptEmailId));
  assert.ok(storage.listImages().some(receipt => receipt.review.store === 'CORNER PHARMACY'));
});
