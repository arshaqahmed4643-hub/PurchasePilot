import assert from 'node:assert/strict';
import test from 'node:test';
import { readEmail } from '../email.mjs';
import { receiptFields } from '../dist/receipt-ocr.js';

function confirmation(plain, html, headers = []) {
  return Buffer.from([
    ...headers, 'From: Example Store <orders@example.test>', 'Subject: Order confirmation',
    'MIME-Version: 1.0', 'Content-Type: multipart/alternative; boundary=sep', '',
    '--sep', 'Content-Type: text/plain', '', plain,
    '--sep', 'Content-Type: text/html', '', html, '--sep--',
  ].join('\r\n'));
}

test('uses the first valid delivery timestamp, then the sender date, when the receipt has no purchase date', async () => {
  const headers = [
    'Received: from store by inbox.example.test; Wed, 03 Dec 2025 18:00:00 -0500',
    'Date: Tue, 02 Dec 2025 18:00:00 -0500',
  ];
  const delivered = await readEmail(confirmation('Grand total $14.75', '', headers));
  assert.equal(delivered.dateSource, 'email-received');
  const sent = await readEmail(confirmation('Grand total $14.75', '', headers.slice(1)));
  assert.equal(sent.dateSource, 'email-sent');
  assert.ok(delivered.date > sent.date);
  const explicit = await readEmail(confirmation('Purchase date: December 1, 2025', '', headers));
  assert.equal(explicit.date, '2025-12-01');
  assert.equal(explicit.dateSource, undefined);
  const conflicting = await readEmail(confirmation('Purchase date: December 1, 2025', '<p>Purchase date: December 2, 2025</p>', headers));
  assert.equal(conflicting.date, undefined);
});

test('finds an HTML order total when the plain-text alternative only lists item prices', async () => {
  const email = confirmation('Quantity 1 | Price USD 1.99',
    '<table><tr><td>Order Subtotal</td><td>USD 1.99</td></tr><tr><td>Taxes</td><td>USD 0.14</td></tr>' +
    '<tr><td>Order Total</td><td>USD 2.13</td></tr></table>');
  assert.equal((await readEmail(email)).amount, '2.13');
});

test('leaves the total open for review when explicit order totals conflict', async () => {
  assert.equal((await readEmail(confirmation('Order total $20.00', '<p>Order total $22.00</p>'))).amount, undefined);
});

test('does not promote an item price, subtotal or tax into the purchase total', async () => {
  assert.equal((await readEmail(confirmation('Price $10.00\nSubtotal $10.00\nTax total $1.00', ''))).amount, undefined);
});

test('extracts an explicit protection plan price without using the covered item’s price range', async () => {
  const html = '<blockquote><table><tr><td>Plan Price:&nbsp;</td><td>$10.99</td></tr>' +
    '<tr><td>Covered item price range</td><td>$50.00 to $59.99</td></tr></table></blockquote>';
  const fields = await readEmail(confirmation('', html));
  assert.equal(fields.amount, '10.99');
  assert.match(fields.preview, /Plan Price: \$10\.99/);
  assert.equal((await readEmail(confirmation('Order total $13.22', html))).amount, '13.22');
  assert.equal(receiptFields('Protection Plan Price: $10.99 to $14.99').amount, undefined);
});

test('chooses the final total over a subtotal, tax, and line-item price', () => {
  const order = 'Example Store\nItem subtotal: $51.99\nShipping & Handling: $0.00\n' +
    'Total before tax: $51.99\nEstimated tax: $3.64\nTotal: $55.63\nKeyboard $51.99';
  assert.equal(receiptFields(order).amount, '55.63');
  assert.equal(receiptFields('Total $10.99\nTotal $12.99').amount, undefined);
  assert.equal(receiptFields('Refund total: $10.99\nTotal: -$10.99').amount, undefined);
});

test('finds the labeled purchase date in an HTML table before considering other dates', async () => {
  const email = confirmation('Delivered on 3/10/2025',
    '<table><tr><td>Delivery date</td><td>March 10, 2025</td></tr>' +
    '<tr><td>Date purchased:</td><td>Friday, March 7, 2025</td></tr></table>');
  assert.equal((await readEmail(email)).date, '2025-03-07');
});

test('ignores delivery and warranty dates and leaves conflicting purchase dates blank', async () => {
  assert.equal((await readEmail(confirmation('Warranty expires on 2025-11-07\nDelivered on March 10, 2025', ''))).date, undefined);
  const delivery = confirmation('', '<table><tr><td>Delivery date</td><td>March 10, 2025</td></tr></table>');
  assert.equal((await readEmail(delivery)).date, undefined);
  const email = confirmation('Order date: 2025-03-07', '<p>Order date: March 8, 2025</p>');
  assert.equal((await readEmail(email)).date, undefined);
});

test('recognizes numeric and month-name dates in photo receipt text', () => {
  assert.equal(receiptFields('Corner Store\n3/7/25 12:30\nTotal $2.13').date, '2025-03-07');
  assert.equal(receiptFields('Corner Store\nTransaction date: 7 Mar 2025').date, '2025-03-07');
  assert.equal(receiptFields('Corner Store\n2025-02-30').date, undefined);
});

test('autofills an explicit return deadline from email and photo receipt text', async () => {
  const email = confirmation('Order date: 2026-12-01\nWarranty expires on 2027-03-01',
    '<table><tr><td>Return deadline</td><td>December 6, 2026</td></tr></table>');
  const fields = await readEmail(email);
  assert.equal(fields.date, '2026-12-01');
  assert.equal(fields.returnBy, '2026-12-06');
  assert.equal(fields.warrantyEnd, '2027-03-01');
  assert.equal(receiptFields('Sample Shop\nPurchase date: 2026-12-01\nReturn by 12/31/2026').returnBy, '2026-12-31');
});

test('leaves uncertain, unrelated, or ineligible return dates blank', async () => {
  for (const lines of [
    'Delivery date: December 6, 2026\nWarranty expires on 2027-03-01',
    'Return within 30 days',
    'Return by 12/06/2026',
    'Return by 2026-11-30',
    'Return by 2026-12-06 or 14 days after delivery',
    'Final sale\nReturn by 2026-12-06',
  ]) {
    assert.equal(receiptFields('Sample Shop\nPurchase date: 2026-12-01\n' + lines).returnBy, undefined, lines);
  }
  const conflicting = confirmation('Return by 2026-12-06', '<p>Return deadline: December 7, 2026</p>');
  assert.equal((await readEmail(conflicting)).returnBy, undefined);
  assert.equal(receiptFields('Sample Shop\nLast day to return\n2026-12-01').date, undefined);
});

test('extracts explicit warranty expiration without guessing from generic warranty terms', async () => {
  const confirmationText = 'Order placed March 7, 2025\nManufacturer warranty expiration date:\nMarch 7, 2027';
  assert.equal(receiptFields(confirmationText).warrantyEnd, '2027-03-07');
  assert.equal((await readEmail(confirmation(confirmationText, ''))).warrantyEnd, '2027-03-07');
  assert.equal((await readEmail(confirmation('Purchase date: December 1, 2026\nLimited electronics warranty expires on 2027-03-01.', ''))).warrantyEnd,
    '2027-03-01');
  assert.equal(receiptFields('Order placed March 7, 2025\nIncludes a two-year limited warranty').warrantyEnd, undefined);
  assert.equal(receiptFields(confirmationText + '\nWarranty ends March 7, 2028').warrantyEnd, undefined);
});
