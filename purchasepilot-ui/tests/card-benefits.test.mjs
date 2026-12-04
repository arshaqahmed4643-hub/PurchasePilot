import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { handleApi } from '../api.mjs';
import { activeCardOffers, CARD_BENEFITS_LINKS, CARD_ISSUERS, cardProduct } from '../dist/card-benefits-data.js';
import { validPaymentLabel } from '../dist/model.js';
import { openStorage } from '../storage.mjs';

async function request(storage, method, body, path = '/api/cards', privacy = { cardAccessUntil: () => Date.now() + 1000 }) {
  const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), { method, headers: {} });
  let status, result;
  await handleApi(req, {
    writeHead(code) { status = code; return this; },
    end(bytes) { if (bytes) result = JSON.parse(bytes); },
  }, storage, path, privacy);
  return { status, result };
}

test('saves card products per account and preserves them on reopening storage', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'purchasepilot-card-benefits-'));
  const ownDirectory = join(directory, 'first');
  let storage = openStorage(ownDirectory);
  const other = openStorage(join(directory, 'second'));
  t.after(() => {
    storage.close();
    other.close();
    rmSync(directory, { recursive: true });
  });
  const card = await request(storage, 'POST', { issuer: 'discover', product: 'it-cash-back', last4: '0042' });
  assert.equal(card.status, 201);
  assert.deepEqual(Object.keys(card.result), ['id']);
  const discover = {
    id: card.result.id, issuer: 'discover', issuerName: 'Discover', product: 'it-cash-back', name: 'Discover it Cash Back', last4: '0042',
  };
  assert.equal((await request(storage, 'POST', { issuer: 'discover', name: '  discover it  cash back ' })).status, 409);
  const custom = await request(storage, 'POST', { issuer: 'other', issuerName: 'Local Credit Union', name: 'Everyday Visa' });
  assert.equal(custom.status, 201);
  const unlisted = {
    id: custom.result.id, issuer: 'other', issuerName: 'Local Credit Union', product: null, name: 'Everyday Visa', last4: null,
  };
  assert.deepEqual((await request(other, 'GET')).result, []);
  const cardPath = '/api/cards/' + card.result.id;
  assert.equal((await request(other, 'DELETE', undefined, cardPath)).status, 404);

  storage.close();
  storage = openStorage(ownDirectory);
  assert.deepEqual((await request(storage, 'GET')).result, [unlisted, discover]);
  assert.equal((await request(storage, 'DELETE', undefined, cardPath)).status, 204);
  assert.deepEqual((await request(storage, 'GET')).result, [unlisted]);
});

test('rejects issuer and product mismatches and fields for sensitive card details', async () => {
  const storage = { addCard() { assert.fail('Invalid card profile reached storage'); } };
  for (const input of [
    { issuer: 'unknown', name: 'Example' },
    { issuer: 'chase', product: 'it-cash-back' },
    { issuer: 'discover', product: 'constructor' },
    { issuer: 'discover', name: 'Example', cardNumber: 'unused test field' },
    { issuer: 'discover', name: 'Example', securityCode: '000' },
    { issuer: 'discover', name: 'Example', expiration: '12/27' },
    { issuer: 'discover', product: 'it-cash-back', last4: '0000 0000 0000 0000' },
    { issuer: 'discover', product: 'it-cash-back', last4: 1234 },
    { issuer: 'discover', name: 'Credit Card 0000 0000 0000 0000' },
    { issuer: 'discover', name: 'Card CVC 123' },
    { issuer: 'other', issuerName: '   ', name: 'Example' },
  ]) {
    assert.equal((await request(storage, 'POST', input)).status, 400, JSON.stringify(input));
  }
});

test('opens card profiles from before optional last-four storage was added', t => {
  const directory = mkdtempSync(join(tmpdir(), 'purchasepilot-card-migration-'));
  const database = new DatabaseSync(join(directory, 'purchases.sqlite'));
  database.exec(`
    CREATE TABLE card_profiles (id TEXT PRIMARY KEY, issuer TEXT NOT NULL,
      issuerName TEXT NOT NULL COLLATE NOCASE, product TEXT, name TEXT NOT NULL COLLATE NOCASE,
      UNIQUE (issuer, issuerName, name));
    INSERT INTO card_profiles VALUES ('legacy', 'discover', 'Discover', 'it-cash-back', 'Discover it Cash Back');
  `);
  database.close();
  const storage = openStorage(directory);
  t.after(() => {
    storage.close();
    rmSync(directory, { recursive: true });
  });
  assert.equal(storage.listCards()[0].name, 'Discover it Cash Back');
  assert.equal(storage.listCards()[0].last4, null);
});

test('catalog entries include a single matching issuer and allowlisted HTTPS links', () => {
  for (const [issuerId, issuer] of Object.entries(CARD_ISSUERS)) {
    assert.ok(CARD_BENEFITS_LINKS.has(issuer.website));
    assert.ok(CARD_BENEFITS_LINKS.has(issuer.offers[2]));
    for (const [productId, product] of Object.entries(issuer.products)) {
      assert.equal(cardProduct(issuerId, productId), product);
      assert.ok(product.rates.length);
      assert.ok(CARD_BENEFITS_LINKS.has(product.source));
    }
  }
  for (const url of CARD_BENEFITS_LINKS) {
    const parsed = new URL(url);
    assert.equal(parsed.protocol, 'https:');
    assert.equal(url, parsed.href);
    assert.equal(parsed.username + parsed.password, '');
  }
});

test('shows public offers only during the stated offer dates', () => {
  const discover = cardProduct('discover', 'it-cash-back');
  assert.equal(activeCardOffers(discover, '2026-09-30').length, 0);
  assert.equal(activeCardOffers(discover, '2026-10-01').length, 1);
  assert.equal(activeCardOffers(discover, '2026-12-31').length, 1);
  assert.equal(activeCardOffers(discover, '2027-01-01').length, 0);
  assert.equal(activeCardOffers(undefined, '2026-12-03').length, 0);
});

test('accepts a masked card suffix in receipt payment labels and rejects payment credentials', () => {
  assert.equal(validPaymentLabel('Visa •••• 0042'), true);
  assert.equal(validPaymentLabel('0000 0000 0000 0000'), false);
  assert.equal(validPaymentLabel('Visa 04/28'), false);
  assert.equal(validPaymentLabel('CVV 123'), false);
});
