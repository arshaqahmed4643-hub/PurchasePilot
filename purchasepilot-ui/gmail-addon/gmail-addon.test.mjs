import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { openStorage } from '../storage.mjs';
import { createGmailReceiver, createHostedGmailReceiver } from './receiver.mjs';
import { createGmailImport } from '../gmail-import.mjs';
import { setupGmailConnection } from '../gmail-connection.mjs';
import { Readable } from 'node:stream';

const token = randomBytes(32).toString('base64url');
const pullToken = randomBytes(32).toString('base64url');
const email = [
  'From: Test Store <orders@example.test>',
  'To: Buyer <buyer@example.test>',
  'Subject: Order receipt',
  'MIME-Version: 1.0',
  'Content-Type: text/plain; charset=utf-8',
  '',
  'Grand total: $55.63',
].join('\r\n');

test('Gmail action reads only the opened message and sends its original content', () => {
  const url = 'https://connector.example.test/gmail/receipts';
  const properties = { PURCHASEPILOT_RECEIPT_URL: url, PURCHASEPILOT_IMPORT_TOKEN: token };
  const calls = [];
  let status = 202;
  let payload;
  const script = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: name => properties[name] }) },
    GmailApp: {
      setCurrentMessageAccessToken: access => calls.push(access),
      getMessageById: id => {
        calls.push(id);
        return { getSubject: () => 'Order receipt', getRawContent: () => email };
      },
    },
    Utilities: { newBlob: contents => ({ getBytes: () => Buffer.from(contents) }) },
    UrlFetchApp: { fetch: (target, options) => {
      calls.push(target, options);
      return { getResponseCode: () => status, getContentText: () => JSON.stringify(payload) };
    } },
    CardService: {
      newNotification: () => ({ setText: text => text }),
      newActionResponseBuilder: () => ({ setNotification: text => ({ build: () => text }) }),
    },
  };
  runInNewContext(readFileSync(new URL('./ReceiptWizard.gs', import.meta.url), 'utf8'), script);
  assert.match(script.saveOpenReceipt({}), /Reopen/);
  assert.deepEqual(calls, []);
  assert.match(script.saveOpenReceipt({ gmail: { messageId: 'current', accessToken: 'temporary' } }), /Queued for PurchasePilot/);
  const [access, id, destination, request] = calls;
  assert.deepEqual([access, id, destination], ['temporary', 'current', url]);
  assert.equal(request.headers.Authorization, 'Bearer ' + token);
  assert.equal(decodeURIComponent(request.headers['X-Receipt-Name']), 'Order receipt.eml');
  assert.equal(request.payload.toString(), email);
  assert.equal(request.followRedirects, false);
  status = 200;
  payload = { queued: true };
  const event = { gmail: { messageId: 'current', accessToken: 'temporary' } };
  assert.match(script.saveOpenReceipt(event), /already queued/);
  payload = { imported: true };
  assert.match(script.saveOpenReceipt(event), /Duplicate email/);
});

test('queue survives restart, imports once, and removes the email after acknowledgement', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'purchasepilot-gmail-'));
  const storage = openStorage(join(directory, 'account'));
  const queue = join(directory, 'gmail.sqlite');
  let receiver;
  let base;
  async function start() {
    receiver = createGmailReceiver(queue, token, pullToken);
    receiver.listen(0, '127.0.0.1');
    await once(receiver, 'listening');
    base = 'http://127.0.0.1:' + receiver.address().port;
  }
  const stop = () => new Promise(resolve => receiver.close(resolve));
  t.after(async () => {
    if (receiver?.listening) await stop();
    storage.close();
    rmSync(directory, { recursive: true });
  });
  await start();
  const url = base + '/gmail/receipts';
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'message/rfc822',
    'X-Receipt-Name': encodeURIComponent('Order receipt.eml') };
  assert.equal((await fetch(url)).status, 404);
  assert.equal((await fetch(base + '/api/receipts', { headers })).status, 404);
  assert.equal((await fetch(url + '/next', { headers })).status, 401);
  assert.equal((await fetch(url, { method: 'POST', body: email })).status, 401);
  assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, Authorization: 'Bearer ' + pullToken }, body: email })).status, 401);
  const first = await fetch(url, { method: 'POST', headers, body: email });
  assert.equal(first.status, 202);
  assert.deepEqual(await first.json(), { queued: true });
  assert.equal((await fetch(url, { method: 'POST', headers, body: email })).status, 200);
  assert.deepEqual(storage.listImages(), []);
  await stop();
  assert.equal(readFileSync(queue).includes('Grand total'), false);
  await start();

  let loseAck = true;
  const sync = createGmailImport({
    PURCHASEPILOT_GMAIL_QUEUE_URL: 'https://connector.example.test/gmail/receipts',
    PURCHASEPILOT_GMAIL_PULL_TOKEN: pullToken,
    PURCHASEPILOT_GMAIL_ACCOUNT: 'test-account',
  }, (url, options) => {
    if (options.method === 'DELETE' && loseAck) {
      loseAck = false;
      throw new Error('Disconnected before acknowledgement');
    }
    return fetch(base + new URL(url).pathname, options);
  });
  assert.deepEqual(await sync('another-account', () => storage), { enabled: false, imported: 0 });
  const firstImport = await sync('test-account', () => storage);
  assert.deepEqual(firstImport, { enabled: true, imported: 1, reviewIds: [storage.listImages()[0].id], retry: true });
  assert.deepEqual(await sync('test-account', () => storage), { enabled: true, imported: 0 });
  const [receipt, extra] = storage.listImages();
  assert.equal(extra, undefined);
  assert.equal(receipt.review.cents, 5563);
  assert.equal(Buffer.from(storage.getImage(receipt.id).content).toString(), email);
  assert.equal((await fetch(base + '/gmail/receipts/next', {
    headers: { Authorization: 'Bearer ' + pullToken },
  })).status, 204);
  await stop();
  await start();
  const duplicate = await fetch(base + '/gmail/receipts', { method: 'POST', headers, body: email });
  assert.equal(duplicate.status, 200);
  assert.deepEqual(await duplicate.json(), { imported: true });
});

test('hosted Gmail pairing isolates two accounts and requires a new code after disconnecting', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'purchasepilot-gmail-pairing-'));
  const addonToken = randomBytes(32).toString('base64url');
  const encryptionKey = randomBytes(32).toString('base64url');
  const receiver = createHostedGmailReceiver(join(directory, 'gmail.sqlite'), addonToken, encryptionKey);
  const first = openStorage(join(directory, 'first'));
  const second = openStorage(join(directory, 'second'));
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  t.after(async () => {
    await new Promise(resolve => receiver.close(resolve));
    first.close();
    second.close();
    rmSync(directory, { recursive: true });
  });
  const base = 'http://127.0.0.1:' + receiver.address().port;
  const relay = (path, method, credential, body) => fetch(base + '/gmail/' + path, {
    method, body, headers: { Authorization: 'Bearer ' + credential, 'Content-Type': path === 'receipts' ? 'message/rfc822' : 'application/json' },
  });
  const desktop = setupGmailConnection({
    encrypt: async value => Buffer.from(value).reverse(),
    decrypt: async value => Buffer.from(value).reverse().toString(),
  }, { PURCHASEPILOT_GMAIL_SERVICE_URL: 'https://connector.example.test/gmail/receipts' },
  (url, options) => fetch(base + new URL(url).pathname, options));
  async function app(storage, route, method, input) {
    const request = Readable.from(input ? [Buffer.from(JSON.stringify(input))] : []);
    Object.assign(request, { method, headers: {} });
    let status;
    let result;
    await desktop.handle(request, {
      writeHead(code) { status = code; return this; },
      end(body) { result = JSON.parse(body); },
    }, '/api/gmail/' + route, { username: 'fixture' }, storage);
    return [status, result];
  }
  assert.equal((await relay('connections', 'POST', 'invalid')).status, 401);
  const firstPair = await (await relay('connections', 'POST', addonToken)).json();
  const secondPair = await (await relay('connections', 'POST', addonToken)).json();
  assert.equal((await relay('receipts', 'POST', firstPair.token, email)).status, 409);
  assert.deepEqual(await app(first, 'connection', 'POST', { code: firstPair.code }),
    [200, { available: true, connected: true, installUrl: '' }]);
  assert.equal((await app(second, 'connection', 'POST', { code: firstPair.code }))[0], 409);
  assert.equal((await app(second, 'connection', 'POST', { code: secondPair.code }))[0], 200);
  const status = await relay('connections', 'GET', firstPair.token);
  assert.deepEqual(await status.json(), { connected: true });
  assert.equal((await relay('receipts', 'POST', firstPair.token, email)).status, 202);
  assert.equal((await relay('receipts/next', 'GET', firstPair.token)).status, 401);
  assert.deepEqual(await app(second, 'import', 'POST'), [200, { enabled: true, imported: 0 }]);
  const imported = await app(first, 'import', 'POST');
  assert.deepEqual(imported, [200, { enabled: true, imported: 1, reviewIds: [first.listImages()[0].id] }]);
  assert.equal(first.listImages()[0].review.cents, 5563);
  assert.equal(second.listImages().length, 0);
  const duplicate = await relay('receipts', 'POST', firstPair.token, email);
  assert.equal(duplicate.status, 200);
  assert.deepEqual(await duplicate.json(), { imported: true });
  const discover = readFileSync(new URL('../tests/fixtures/card-alerts/discover.eml', import.meta.url));
  assert.equal((await relay('receipts', 'POST', firstPair.token, discover)).status, 202);
  assert.deepEqual(await app(first, 'import', 'POST'), [200, { enabled: true, imported: 0, purchases: 1 }]);
  const [purchase] = JSON.parse(first.getPurchases().records);
  assert.equal(purchase.store, 'BEST BUY');
  assert.equal(purchase.cents, 124995);
  assert.ok(first.getImage(purchase.receiptEmailId));
  assert.deepEqual(await (await relay('receipts', 'POST', firstPair.token, discover)).json(), { imported: true });
  assert.equal((await relay('receipts', 'POST', secondPair.token, discover)).status, 202);
  assert.equal((await app(first, 'connection', 'DELETE'))[1].connected, false);
  assert.equal((await relay('receipts', 'POST', firstPair.token, email)).status, 401);
  assert.equal((await relay('connections', 'GET', firstPair.token)).status, 401);
  assert.equal(first.listImages().length, 2);
});
