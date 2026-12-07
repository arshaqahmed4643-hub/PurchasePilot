import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { classifyReceiptEmail } from '../receipt-candidate.mjs';

const email = (subject, body, from = 'Sample Store <orders@example.test>', type = 'text/plain') => Buffer.from([
  'From: ' + from, 'Date: Tue, 04 Nov 2025 10:30:00 -0500', 'Subject: ' + subject,
  'Content-Type: ' + type + '; charset=UTF-8', '', body,
].join('\r\n'));

for (const [issuer, expectedTotal] of [
  ['discover', '1249.95'], ['capital-one', '18.42'], ['washington-trust', '72.08'], ['chase', '8.50'],
  ['american-express', '37.00'], ['bank-of-america', '123.45'], ['citi', '62.17'],
  ['wells-fargo', '148.66'], ['us-bank', '269.00'], ['pnc', '89.99'], ['td-bank', '76.35'], ['navy-federal', '46.80'],
]) {
  test('accepts a complete ' + issuer + ' card alert', async () => {
    const bytes = await readFile(new URL('./fixtures/card-alerts/' + issuer + '.eml', import.meta.url));
    const result = await classifyReceiptEmail(bytes);
    assert.equal(result.action, 'save', result.reason);
    assert.equal(result.fields.amount, expectedTotal);
  });
}

// Normalized excerpts from public examples. Account IDs, addresses and card details are omitted.
for (const [name, subject, body, action, total] of [
  // https://finance.uw.edu/merchant-services/files/files/TouchNet_How_to_guide/building-a-marketplace-store.pdf#page=9
  ['TouchNet customer email', 'Order Receipt TEST', 'Store: Merchant Services\nDate: May 5, 2020\nPayment type: credit card\nTotal: $175.00', 'save', '175.00'],
  // https://in.nau.edu/wp-content/uploads/sites/162/2018/09/EBusinessExamplesCustomerReceipt-ek.pdf
  ['CyberSource customer email', 'Order Confirmation', 'Merchant: Northern Arizona University\nDate: April 29, 2014\nOrder number: A1404\nOrder Total: Total amount $125.00', 'save', '125.00'],
  // https://drag.email/transactional
  ['Vercel paid receipt layout', 'Your receipt from Vercel #ABC123', 'Merchant: Vercel\nPaid on November 4, 2025\nAmount paid: $20.00', 'save', '20.00'],
  ['card account payment layout', 'We have received your payment', 'Payment amount: $25.00\nAvailable credit updates after the posting date.', 'skip'],
  ['scheduled card payment layout', 'Your payment of $100 is scheduled for November 4', 'Payment status: Scheduled\nAmount: $100.00', 'skip'],
  ['rent payment still processing layout', 'Your rent payment is processing', 'Payment status: Processing\nPayment amount: $800.00', 'skip'],
  // https://nitrosend.com/email-examples/receipt
  ['restaurant receipt layout', 'Your order at the restaurant', 'Merchant: Restaurant\nTotal: AUD 25.00', 'review'],
  ['digital order receipt layout', 'Your Kobo order receipt', 'Merchant: Kobo\nGrand total: CAD 13.56', 'review'],
  ['donation receipt layout', 'Thank you for your donation', 'Amount paid: AUD 50.00', 'review'],
]) {
  test('routes the public ' + name, async () => {
    const candidate = await classifyReceiptEmail(email(subject, body));
    assert.equal(candidate.action, action, candidate.reason);
    if (total) assert.equal(candidate.fields.amount, total);
  });
}

for (const [subject, body, action, reason] of [
  ['Save $20 on your next purchase', 'Grand total: $59.99', 'skip', 'promotion'],
  ['Your order has shipped', 'Order #12345\nGrand total: $59.99', 'skip', 'non-purchase-status'],
  ['Your pickup order is ready', 'Order #12345\nAmount paid: $59.99', 'skip', 'non-purchase-status'],
  ['Invoice reminder', 'Invoice #12345\nAmount due: $39.99', 'skip', 'non-purchase-status'],
  ['Purchase declined', 'Merchant: Example Store\nTransaction amount: $61.99', 'skip', 'non-purchase-status'],
  ['Your refund was processed', 'Amount refunded: $12.25\nOrder total: $61.99', 'skip', 'non-purchase-status'],
  ['Receipt preview before you buy', 'Grand total: $72.18', 'skip', 'promotion'],
  ['Your cart is waiting', 'Cart total: $29.50\nUse promo code EXAMPLE', 'skip', 'promotion'],
  ['Receipt #ABC123', 'Order status: Canceled\nPaid on November 4, 2025\nAmount paid: $42.11', 'skip', 'non-purchase-status'],
  ['Receipt #ABC123', 'Order status: Processing\nAmount paid: $42.11', 'save', 'purchase-confirmed'],
  ['Receipt #ABC123', 'Please keep this message.', 'review', 'missing-or-ambiguous-fields'],
  ['Order confirmation', 'Merchant: Example Store\nAmount due: $25.00', 'review', 'payment-not-confirmed'],
  ['Receipt #ABC123', 'Grand total: $69.99\nAmount paid: $49.99', 'review', 'conflicting-totals'],
  ['Receipt #ABC123', 'Amount charged:\n$49.99\nGrand total: $69.99', 'review', 'conflicting-totals'],
  ['Receipt #ABC123', 'Amount paid: $42.11\nAmount paid: $47.11', 'review', 'missing-or-ambiguous-fields'],
  ['Receipt #ABC123', 'Amount paid: £42.11', 'review', 'currency'],
  ['Receipt #ABC123', 'Total: 19.99 EUR', 'review', 'currency'],
  ['Fwd: Receipt #ABC123', 'Amount paid: $42.11', 'review', 'quoted-or-forwarded'],
  ['Payment received', 'Total paid: $19.99', 'save', 'purchase-confirmed'],
  ['Account notice', 'Paid on November 4, 2025\nAmount paid: $19.99', 'save', 'purchase-confirmed'],
  ['Thanks for your purchase', 'Amount paid: $42.11\nEnjoy 10% off your next purchase.', 'save', 'purchase-confirmed'],
]) {
  test('classifies ' + subject + ' with ' + reason, async () => {
    const candidate = await classifyReceiptEmail(email(subject, body));
    assert.deepEqual([candidate.action, candidate.reason], [action, reason]);
  });
}

test('uses order markup in a standalone JSON-LD script without reading a quoted template as an actual order', async () => {
  const body = '<p>Merchant: Example Store</p><p>Grand total: $15.00</p>';
  const order = '<script type="application/ld+json">{"@type":"Order","price":"15.00"}</script>';
  const wrapped = text => email('Message from Example Store', text, undefined, 'text/html');
  assert.equal((await classifyReceiptEmail(wrapped(order + body))).action, 'save');
  assert.equal((await classifyReceiptEmail(wrapped('<pre>{"@type":"Order"}</pre>' + body))).action, 'skip');
});
