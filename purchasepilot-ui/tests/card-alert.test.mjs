import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { handleApi } from '../api.mjs';
import { readEmail } from '../email.mjs';

const fixture = name => readFile(new URL('./fixtures/card-alerts/' + name + '.eml', import.meta.url));

for (const [issuer, amount, store, category, date = '2025-11-03'] of [
  ['discover', '1249.95', 'BEST BUY', 'Electronics'],
  ['capital-one', '18.42', 'PANERA BREAD', 'Food'],
  ['washington-trust', '72.08', 'Ocean State Market', 'Groceries'],
  ['chase', '8.50', 'Harbor Coffee', 'Food'],
  ['american-express', '37.00', 'HARBOR PHARMACY', 'Health'],
  ['bank-of-america', '123.45', 'Market Basket', 'Groceries', '2025-11-04'],
  ['citi', '62.17', 'Café Sol', 'Food', '2025-11-05'],
  ['wells-fargo', '148.66', 'OLD NAVY', 'Clothing', '2025-11-02'],
  ['us-bank', '269.00', 'IKEA', 'Home', '2025-11-04'],
  ['pnc', '89.99', 'MICRO CENTER', 'Electronics', '2025-11-05'],
  ['td-bank', '76.35', 'Northline Supply', 'Clothing', '2025-11-05'],
  ['navy-federal', '46.80', 'Harbor Fuel', 'Other', '2025-11-04'],
]) {
  test('extracts the purchase from a mock ' + issuer + ' alert', async () => {
    const fields = await readEmail(await fixture(issuer));
    assert.deepEqual(
      [fields.amount, fields.store, fields.category, fields.date, fields.item],
      [amount, store, category, date, 'Card purchase at ' + store],
    );
    assert.equal(fields.dateSource, undefined);
  });
}

test('keeps the populated Discover HTML in the review when plain text omits the values', async () => {
  const source = (await fixture('discover')).toString().replace('Your purchase alert threshold is $25.00.',
    'Merchant:\r\nDate:\r\nAmount:');
  const fields = await readEmail(Buffer.from(source));
  assert.equal(fields.store, 'BEST BUY');
  assert.equal(fields.date, '2025-11-03');
  assert.equal(fields.amount, '1249.95');
  assert.match(fields.preview, /BEST BUY #145/);
});

test('infers categories from card statement merchant names and payment descriptors', async () => {
  for (const [merchant, expected, category = 'Retail'] of [
    ['TST*CHEESE LOUISE FOOD', 'Food'],
    ['TST* CAPO SOUTH BOSTON', 'Food'],
    ['CVS/PHARMACY #00979', 'Health'],
    ['SQ *Riverfront Optical', 'Health'],
    ['STOP & SHOP 0716', 'Groceries'],
    ['SP *Northside Footwear', 'Clothing'],
    ['Harbor Furniture Outlet', 'Home'],
    ['Metro Camera Shop', 'Electronics'],
    ['SQ *Northline Supply', 'Other'],
    ['TST* CAPO SOUTH BOSTON', 'Groceries', 'Supermarkets'],
  ]) {
    const mail = Buffer.from([
      'From: Discover Card <alerts@discover.example>',
      'Subject: Transaction Alert',
      '',
      'Merchant: ' + merchant,
      'Date: November 3, 2025',
      'Amount: $15.00',
      'Category: ' + category,
    ].join('\r\n'));
    assert.equal((await readEmail(mail)).category, expected, merchant);
  }
});

test('extracts a forwarded card alert through the normal receipt upload endpoint', async () => {
  const bytes = Buffer.from([
    'From: Sample Customer <customer@example.test>',
    'Subject: Fwd: Instant Purchase Notification',
    '',
    '---------- Forwarded message ---------',
    'From: Capital One <alerts@capitalone.example>',
    'Date: Tue, 04 Nov 2025 10:30:00 -0500',
    'Subject: Instant Purchase Notification',
    'To: Sample Customer <customer@example.test>',
    '',
    'A purchase of $18.42 was made on your Capital One card ending in 1234',
    'on Monday, November 3, 2025 at PANERA BREAD.',
  ].join('\r\n'));
  const req = Object.assign(Readable.from([bytes]), {
    method: 'POST',
    headers: { 'content-type': 'message/rfc822', 'x-receipt-name': 'card-alert.eml' },
  });
  let status, result, review;
  await handleApi(req, {
    writeHead(code) { status = code; return this; },
    end(body) { result = JSON.parse(body); },
  }, { addImage(_name, _type, _bytes, fields) { review = fields; return { id: 'mock-receipt' }; } }, '/api/receipts');
  assert.equal(status, 201, JSON.stringify(result));
  assert.equal(review.store, 'PANERA BREAD');
  assert.equal(review.cents, 1842);
  assert.equal(result.emailFields.category, 'Food');
  assert.equal(result.emailFields.date, '2025-11-03');
});

test('keeps uncertain fields open and ignores non-purchase card alerts', async () => {
  const mail = (subject, body) => Buffer.from([
    'From: Discover Card <alerts@discover.example>',
    'Date: Tue, 04 Nov 2025 10:30:00 -0500',
    'Subject: ' + subject, '', body,
  ].join('\r\n'));
  const fields = await readEmail(mail('Purchase alert',
    'Merchant: Discover Card\nTransaction Amount: $15.00\nTransaction Amount: $20.00\nPosting Date: 11/04/2025'));
  assert.equal(fields.amount, undefined);
  assert.equal(fields.store, undefined);
  assert.equal(fields.date, undefined);
  for (const [subject, extra] of [
    ['Payment received', ''],
    ['Card purchase declined', ''],
    ['Transaction alert', 'Transaction Type:\nCredit'],
  ]) {
    const nonPurchase = await readEmail(mail(subject, 'Merchant: Corner Shop\nAmount: $15.00\n' + extra));
    assert.equal(nonPurchase.amount, undefined, subject + ' ' + extra);
    assert.equal(nonPurchase.store, undefined);
  }
});

test('handles third-party alerts with a merchant and date/time field', async () => {
  const fields = await readEmail(Buffer.from([
    'From: Account Notices <alerts@processor.example>',
    'Subject: Debit Card Transaction Alert',
    '',
    'Amount: USD 15.00',
    'Merchant Name: Corner Shop',
    'Transaction Date/Time: 11/03/2025 9:15 AM ET',
    'Posting Date: 11/04/2025',
  ].join('\r\n')));
  assert.equal(fields.store, 'Corner Shop');
  assert.equal(fields.amount, '15.00');
  assert.equal(fields.date, '2025-11-03');
  assert.equal(fields.category, 'Other');
});
