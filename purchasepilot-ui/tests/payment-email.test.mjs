import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readEmail } from '../email.mjs';

const email = (from, subject, body, type = 'text/plain', date = 'Wed, 05 Nov 2025 17:00:00 -0500') => Buffer.from([
  'From: ' + from, 'Subject: ' + subject, 'Date: ' + date, 'MIME-Version: 1.0',
  'Content-Type: ' + type + '; charset=UTF-8', '', body,
].join('\r\n'));

test('reads Venmo amounts split across HTML cells and gets the payee and note from the receipt', async () => {
  const html = '<p>You paid Sample Recipient</p><table><tr><td>$</td><td>5</td><td>.</td><td>00</td></tr></table>' +
    '<p>Pizza</p><p>See transaction</p><h3>Transaction Details</h3><table>' +
    '<tr><td>Date</td><td>Nov 03, 2025</td></tr><tr><td>Status</td><td>Completed</td></tr>' +
    '<tr><td>Payment Method</td><td>Venmo balance</td></tr><tr><td>Sent From</td><td>@sample-payer</td></tr></table>';
  for (const subject of ['You paid Sample Recipient $5.00', 'Your payment is complete']) {
    const fields = await readEmail(email('Venmo <notice@venmo.com>', subject, html, 'text/html'));
    assert.deepEqual([fields.amount, fields.store, fields.date, fields.item, fields.category, fields.payment],
      ['5.00', 'Sample Recipient', '2025-11-03', 'Pizza', 'Food', 'Venmo']);
    assert.equal(fields.dateSource, undefined);
  }
  const conflicting = await readEmail(email('Venmo <notice@venmo.com>', 'You paid Sample Recipient $10.00', html, 'text/html'));
  assert.equal(conflicting.amount, undefined);
});

test('reads a Cash App amount before a cashtag and uses the label date and payment note', async () => {
  const fields = await readEmail(email('Cash App <notice@cash.app>', 'You sent $24 to $sample-shop',
    'Payment sent\nRecipient: Maple Hardware\nDate sent: 11/03/2025\nMemo: Paint roller\n' +
    'Cash App balance: $250.00\nStatus: Completed'));
  assert.deepEqual([fields.amount, fields.store, fields.category, fields.date, fields.item, fields.payment],
    ['24.00', 'Maple Hardware', 'Home', '2025-11-03', 'Paint roller', 'Cash App']);
});

test('reads Zelle notices from a bank and ignores the remaining transfer limit', async () => {
  const fields = await readEmail(email('Example Bank Alerts <alert@bank.example>', 'Your Zelle payment was sent',
    'Zelle® payment details\nRecipient name: Eastside Market\nPayment Amount | USD 1,220.50\nPayment Date: 2025-11-03\n' +
    'Memo: Groceries\nTransfer status: Completed\nRemaining transfer limit: $1,500.00\nPosted at 2025-11-05'));
  assert.deepEqual([fields.amount, fields.store, fields.date, fields.item, fields.category, fields.payment],
    ['1220.50', 'Eastside Market', '2025-11-03', 'Groceries', 'Groceries', 'Zelle']);
});

test('reads PayPal payment confirmation with a merchant and a separate fee', async () => {
  const fields = await readEmail(email('PayPal <service@paypal.com>', 'Receipt for your payment',
    'You sent a payment of $47.00 USD to Hilltop Books.\nMerchant: Hilltop Books\nPayment amount: $47.00 USD\n' +
    'Fee: $0.00 USD\nTransaction Date: November 3, 2025'));
  assert.deepEqual([fields.amount, fields.store, fields.date, fields.payment],
    ['47.00', 'Hilltop Books', '2025-11-03', 'PayPal']);
});

test('keeps incoming, requested, scheduled, pending and own-account transfers out of autofill', async () => {
  for (const [from, subject, body] of [
    ['Venmo <notice@venmo.com>', 'Sample Sender paid you $5.00', 'Amount: $5.00\nStatus: Completed'],
    ['Cash App <notice@cash.app>', 'Payment request from Sample Sender', 'Payment amount: $30.00\nRecipient: Sample Sender'],
    ['Sample Bank <notice@bank.example>', 'Zelle payment confirmation', 'Payment amount: $30.00\nStatus\nScheduled\nRecipient: Sample Sender'],
    ['Venmo <notice@venmo.com>', 'You paid Sample Recipient $5.00', 'Status: Pending acceptance\nTransaction amount: $5.00'],
    ['PayPal <service@paypal.com>', 'Your transfer was sent', 'You sent $300.00 to your linked bank account.'],
  ]) {
    const fields = await readEmail(email(from, subject, body));
    assert.equal(fields.amount, undefined, subject);
    assert.equal(fields.store, undefined, subject);
  }
});

test('parses the original sender and sent date of a forwarded payment email', async () => {
  const fields = await readEmail(email('Forwarder <forwarder@example.test>', 'Fwd: Receipt', [
    '---------- Forwarded message ---------',
    'From: Venmo <notice@venmo.com>',
    'Subject: You paid Sample Recipient $8.75',
    'Date: Mon, 03 Nov 2025 17:00:00 -0500',
    '',
    'You paid Sample Recipient',
  ].join('\n')));
  assert.deepEqual([fields.amount, fields.store, fields.date, fields.dateSource],
    ['8.75', 'Sample Recipient', '2025-11-03', 'email-sent']);
});
