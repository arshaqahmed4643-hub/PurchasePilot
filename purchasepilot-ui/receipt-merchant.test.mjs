import test from 'node:test';
import assert from 'node:assert/strict';
import { receiptFields } from './dist/receipt-ocr.js';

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

test('uses distinct product clues for a general retailer and leaves ties open', () => {
  assert.equal(receiptFields('Town Mart\nMilk\nEggs\nKeyboard').category, 'Groceries');
  assert.equal(receiptFields('Town Mart\nMilk\nKeyboard').category, undefined);
  assert.equal(receiptFields('CUSTOMER COPY\nQty Description\nMilk 3.00').store, undefined);
});
