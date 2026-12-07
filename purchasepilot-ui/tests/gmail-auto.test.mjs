import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startServer } from '../server.mjs';
import { openStorage } from '../storage.mjs';

test('automatic Gmail import connects by PKCE, classifies new mail, and remembers deliberate deletions', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'purchasepilot-auto-gmail-'));
  const deviceStorage = {
    encrypt: async value => Buffer.concat([Buffer.from('mock:'), Buffer.from(value)]),
    decrypt: async bytes => bytes.subarray(5).toString(),
  };
  let authorization;
  let consentTime;
  let resumedAt;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let listRequests = 0;
  let rawRequests = 0;
  let revoked = false;
  const scope = 'https://www.googleapis.com/auth/gmail.readonly';
  const email = (subject, body) => Buffer.from([
    'From: Test Shop <orders@example.test>', 'Date: Tue, 04 Nov 2025 10:30:00 -0500', 'Subject: ' + subject, '', body,
  ].join('\r\n')).toString('base64url');
  const messages = {
    a1: email('Order confirmation', 'Order number: AB123\nGrand total: $20.00'),
    a2: email('Save on your next purchase', 'Grand total: $10.00'),
    a3: email('Your receipt', 'Thanks for buying from Test Shop'),
    a4: email('Your receipt #AB123', 'Amount paid: $10.00'),
    a5: email('Your order receipt #AB123', 'Payment date: November 5, 2025\nAmount paid: $20.00'),
    a6: email('Receipt from while paused', 'Amount paid: $16.00'),
    a7: email('Receipt received after resuming', 'Amount paid: $22.00'),
    a8: email('Receipt at the resume cutoff', 'Amount paid: $24.00'),
  };
  const google = async (url, options) => {
    if (url === 'https://oauth2.googleapis.com/token') {
      assert.equal(options.body.get('code'), 'test-code');
      assert.equal(options.body.get('redirect_uri'), authorization.searchParams.get('redirect_uri'));
      assert.equal(createHash('sha256').update(options.body.get('code_verifier')).digest('base64url'),
        authorization.searchParams.get('code_challenge'));
      return Response.json({ scope, access_token: 'fake-access', refresh_token: 'fake-refresh', expires_in: 3600 });
    }
    if (url === 'https://oauth2.googleapis.com/revoke') {
      revoked = options.body.get('token') === 'fake-refresh';
      return new Response(null, { status: 200 });
    }
    assert.equal(options.headers.Authorization, 'Bearer fake-access');
    const path = new URL(url);
    if (path.pathname.endsWith('/profile')) return Response.json({ emailAddress: 'gmail-test@example.test' });
    if (path.pathname.endsWith('/messages')) {
      listRequests++;
      assert.match(path.searchParams.get('q'), /^category:purchases after:\d+ before:\d+$/);
      if (resumedAt) {
        assert.match(path.searchParams.get('q'), new RegExp('after:' + Math.floor(resumedAt / 1000) + '\\b'));
        return Response.json({ messages: [{ id: 'a6' }, { id: 'a7' }, { id: 'a8' }] });
      }
      return path.searchParams.get('pageToken') === 'second'
        ? Response.json({ messages: [{ id: 'a3' }, { id: 'a4' }, { id: 'a5' }] })
        : Response.json({ messages: [{ id: 'a1' }, { id: 'a2' }], nextPageToken: 'second' });
    }
    assert.equal(path.searchParams.get('format'), 'raw');
    rawRequests++;
    const id = path.pathname.split('/').at(-1);
    const arrival = { a4: consentTime - 1, a6: resumedAt - 1, a7: resumedAt + 1, a8: resumedAt }[id] ?? consentTime + 1;
    return Response.json({ internalDate: String(arrival), raw: messages[id] });
  };
  const server = await startServer({
    port: 0, dataDir, deviceStorage,
    gmailAuto: { env: {}, request: google, openAuthorization: async url => { authorization = new URL(url); } },
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  let cookie;
  async function request(path, method = 'GET', body) {
    const response = await fetch(origin + path, {
      method, headers: { 'X-PurchasePilot-Account': 'auto-test', ...(cookie && { Cookie: cookie }),
        ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    return { status: response.status, result: await response.json() };
  }
  const route = '/api/gmail/auto';
  assert.equal((await request(route)).status, 401);
  assert.equal((await request('/api/account/register', 'POST', {
    username: 'auto-test', firstName: 'Auto', lastName: 'Test', email: 'local@example.test',
    password: 'Temporary-test-Password42', passwordConfirmation: 'Temporary-test-Password42',
  })).status, 200);
  assert.equal((await request(route)).result.enabled, false);
  assert.equal((await request(route + '/sync', 'POST')).result.enabled, false);
  const configuration = { installed: { client_id: 'desktop-test.apps.googleusercontent.com', client_secret: 'mock-secret' } };
  assert.equal((await request(route, 'POST', configuration)).result.connecting, true);
  assert.equal(authorization.origin, 'https://accounts.google.com');
  assert.equal(authorization.searchParams.get('scope'), scope);
  assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256');
  const callback = authorization.searchParams.get('redirect_uri');
  const externalNavigation = { headers: { 'Sec-Fetch-Site': 'cross-site' } };
  assert.equal((await fetch(callback + '?state=incorrect&code=test-code', externalNavigation)).status, 400);
  consentTime = Date.now();
  const approved = callback + '?state=' + authorization.searchParams.get('state') + '&code=test-code';
  assert.equal((await fetch(approved, externalNavigation)).status, 200);
  assert.equal((await fetch(approved, externalNavigation)).status, 400);
  const connection = (await request(route)).result;
  assert.equal(connection.email, 'gmail-test@example.test');
  assert.equal(connection.enabled, true);
  assert.equal(connection.since, consentTime);
  assert.doesNotMatch(JSON.stringify(connection), /fake-refresh|mock-secret/);

  const first = (await request(route + '/sync', 'POST')).result;
  assert.equal(first.more, true);
  assert.equal(first.purchases, 1);
  const second = (await request(route + '/sync', 'POST')).result;
  assert.equal(second.reviewIds.length, 1);
  assert.equal(second.purchases, 0);
  assert.ok(second.lastSync);
  assert.equal(rawRequests, 5);

  const storage = openStorage(dataDir);
  try {
    assert.equal(storage.listImages().length, 2);
    const saved = storage.getPurchases();
    assert.equal(JSON.parse(saved.records)[0].cents, 2000);
    assert.ok(storage.savePurchases('[]', saved.etag).etag);
    assert.equal(storage.listImages().length, 1);
  } finally { storage.close(); }
  assert.equal((await request(route + '/sync', 'POST')).result.purchases, 0);
  assert.equal((await request(route + '/sync', 'POST')).result.reviewIds.length, 0);
  assert.equal(rawRequests, 5);
  assert.equal((await request(route, 'PATCH', { enabled: false })).result.enabled, false);
  const requestsBeforePause = listRequests;
  assert.equal((await request(route + '/sync', 'POST')).result.enabled, false);
  assert.equal(listRequests, requestsBeforePause);
  resumedAt = now += 90_500;
  const resumed = (await request(route, 'PATCH', { enabled: true })).result;
  assert.equal(resumed.enabled, true);
  assert.equal(resumed.since, resumedAt);
  assert.equal(resumed.lastSync, undefined);
  const afterResuming = (await request(route + '/sync', 'POST')).result;
  assert.equal(afterResuming.purchases, 1);
  const afterResumingStorage = openStorage(dataDir);
  try {
    const records = JSON.parse(afterResumingStorage.getPurchases().records);
    assert.deepEqual(records.map(record => record.cents), [2200]);
  } finally { afterResumingStorage.close(); }
  assert.equal((await request(route, 'DELETE')).result.connected, false);
  assert.equal(revoked, true);
});
