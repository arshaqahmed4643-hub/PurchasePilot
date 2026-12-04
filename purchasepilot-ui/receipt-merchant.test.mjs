import test from 'node:test';
import assert from 'node:assert/strict';
import { receiptFields } from './dist/receipt-ocr.js';
import { readEmail } from './email.mjs';

function forwardedEmail(html) {
  return Buffer.from([
    'From: Taylor Customer <taylor@cox.net>',
    'To: Avery Customer <avery@example.test>',
    'Subject: Fwd: Protection plan confirmation for a marketplace purchase',
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=utf-8',
    '', html,
  ].join('\r\n'));
}

test('finds the store below register details and prioritizes its category', () => {
  const fields = receiptFields('CUSTOMER COPY\nRegister 12\n123 Main Street\nWelcome to Starbucks #123\nMilk 2.00\nTotal 2.00');
  assert.equal(fields.store, 'Starbucks');
  assert.equal(fields.category, 'Food');
});

test('uses the named seller in a payment processor receipt', () => {
  const fields = receiptFields('Payment confirmation\nSold by: Pine Hardware\nTotal 10.00', 'PayPal');
  assert.equal(fields.store, 'Pine Hardware');
  assert.equal(fields.category, 'Home');
});

test('finds a marketplace seller after the order summary and ignores shipping countries', () => {
  const summary = 'Order placed March 10, 2025 Order # 1234\nUnited States\n' +
    'Item subtotal: $51.99\nGrand total: $55.63\nMechanical Keyboard\nSold by:\nExample Keyboard Store';
  const fields = receiptFields(summary);
  assert.equal(fields.store, 'Example Keyboard Store');
  assert.equal(fields.date, '2025-03-10');
  assert.equal(fields.amount, '55.63');
  assert.equal(receiptFields('Invoice\nUnited States\nTotal: $20.00').store, undefined);
  assert.equal(receiptFields(summary + '\nSold by: Another Store').store, undefined);
});

test('uses distinct product clues for a general retailer and leaves ties open', () => {
  assert.equal(receiptFields('Town Mart\nMilk\nEggs\nKeyboard').category, 'Groceries');
  assert.equal(receiptFields('Town Mart\nMilk\nKeyboard').category, undefined);
  assert.equal(receiptFields('CUSTOMER COPY\nQty Description\nMilk 3.00').store, undefined);
});

test('uses the original business sender of a forwarded receipt', async () => {
  const fields = await readEmail(forwardedEmail(
    '<p>Here is the plan you requested.</p><p>Begin forwarded message:</p>' +
    '<blockquote><p>From: Cedar Protection Team &lt;orders@notifications.cedar.example&gt;</p>' +
    '<p>To: Taylor Customer</p><p>Subject: Your marketplace purchase is protected</p>' +
    '<p>Hello Taylor,</p><table><tr><td>Plan Price:&nbsp;</td><td>$10.99</td></tr></table></blockquote>'));
  assert.equal(fields.store, 'Cedar');
  assert.equal(fields.amount, '10.99');
});

test('avoids guessing from a forwarded customer name and accepts an explicit seller', async () => {
  const body = '<p>Bill to</p><p>Avery Customer</p><p>Grand total $10.99</p>';
  assert.equal((await readEmail(forwardedEmail(body))).store, undefined);
  const fields = await readEmail(forwardedEmail('<p>Seller: Pine Hardware</p>' + body));
  assert.equal(fields.store, 'Pine Hardware');
  assert.equal(fields.amount, '10.99');
  assert.equal(receiptFields('Bill to\nAvery Customer\nPine Hardware\nTotal $10.99').store, 'Pine Hardware');
});
