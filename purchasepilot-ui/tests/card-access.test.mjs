import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startServer } from '../server.mjs';

function codeFor(key, now) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...key].map(character => alphabet.indexOf(character).toString(2).padStart(5, '0')).join('');
  const secret = Buffer.from(bits.match(/.{8}/g).map(byte => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30000)));
  const hash = createHmac('sha1', secret).update(counter).digest();
  return String((hash.readUInt32BE(hash.at(-1) & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}

test('shares verification across protected actions until logout or one hour after closing', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'purchasepilot-card-access-'));
  const deviceStorage = { encrypt: async value => Buffer.from(value), decrypt: async value => value.toString() };
  const start = () => startServer({ port: 0, dataDir: directory, deviceStorage });
  let server = await start();
  async function stop() {
    if (!server.listening) return;
    server.saveVerificationForShutdown();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  t.after(async () => {
    await stop();
    rmSync(directory, { recursive: true });
  });
  const username = 'card-test';
  const password = 'Temporary-test-password42!';
  let now = 1800000001000;
  t.mock.method(Date, 'now', () => now);
  let cookie;
  async function request(path, data, method = data ? 'POST' : 'GET') {
    const headers = { 'X-PurchasePilot-Account': username };
    if (cookie) headers.Cookie = cookie;
    if (data) headers['Content-Type'] = 'application/json';
    const origin = 'http://127.0.0.1:' + server.address().port;
    const response = await fetch(origin + path, { method, headers, body: data && JSON.stringify(data) });
    const updated = response.headers.get('set-cookie');
    if (updated) cookie = updated.split(';')[0];
    const result = response.status === 204 ? undefined : await response.json();
    return { status: response.status, result };
  }
  const cards = '/api/cards';
  const stepUp = '/api/account/sensitive-access';
  const statusPath = stepUp + '?scope=cards';
  assert.equal((await request(cards)).status, 401);
  assert.equal((await request('/api/account/register', {
    username, password, passwordConfirmation: password, firstName: 'Test', lastName: 'User', email: 'card-test@example.test',
  })).status, 200);
  const profile = { issuer: 'discover', product: 'it-cash-back', last4: '0042' };
  assert.equal((await request(cards, profile)).status, 204);
  assert.equal((await request(cards, profile)).status, 204);
  assert.deepEqual((await request(statusPath)).result, { allowed: false, needsPassword: false, setupRequired: true });
  assert.equal((await request(stepUp, { scope: 'cards', code: '123456' })).status, 403);
  assert.equal((await request(cards)).status, 403);

  const { result: { key } } = await request('/api/account/mfa/setup', { password });
  assert.equal((await request('/api/account/mfa/enable', { password, code: codeFor(key, now) })).status, 200);
  assert.equal((await request(cards)).status, 403);
  async function signIn() {
    const login = await request('/api/account/login', { username, password });
    now += 30000;
    assert.equal((await request('/api/account/mfa/verify', {
      challenge: login.result.challenge, code: codeFor(key, now), remember: true,
    })).status, 200);
  }
  await signIn();
  assert.equal((await request('/api/receipts')).status, 403);
  assert.equal((await request('/api/account/email')).status, 403);
  assert.equal((await request('/api/purchases/export')).status, 403);
  now += 30000;
  assert.equal((await request(stepUp, { scope: 'library', code: codeFor(key, now) })).status, 200);
  const opened = await request(cards);
  assert.equal(opened.result[0].last4, '0042');
  assert.equal(opened.result.length, 1);
  const removePath = cards + '/' + opened.result[0].id;
  const hour = 60 * 60 * 1000;
  now += 2 * hour;
  assert.equal((await request(cards)).status, 200);
  assert.equal((await request('/api/receipts')).status, 200);
  assert.equal((await request('/api/account/email')).status, 200);
  assert.equal((await request('/api/purchases/export')).status, 200);
  await stop();
  now += hour - 1;
  server = await start();
  assert.equal((await request(cards)).status, 200);
  await stop();
  now += hour;
  server = await start();
  assert.equal((await request(cards)).status, 403);
  assert.equal((await request(removePath, undefined, 'DELETE')).status, 403);
  assert.equal((await request(stepUp, { scope: 'cards', code: codeFor(key, now) })).status, 200);
  const loggedOutCookie = cookie;
  assert.equal((await request('/api/account/logout', undefined, 'POST')).status, 200);
  cookie = loggedOutCookie;
  assert.equal((await request(cards)).status, 401);
  cookie = undefined;
  await signIn();
  assert.equal((await request(cards)).status, 403);
  assert.equal((await request('/api/receipts')).status, 403);
  now += 30000;
  assert.equal((await request(stepUp, { scope: 'cards', code: codeFor(key, now) })).status, 200);
  assert.equal((await request(removePath, undefined, 'DELETE')).status, 204);
  assert.deepEqual((await request(cards)).result, []);
});
