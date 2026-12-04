import assert from 'node:assert/strict';
import test from 'node:test';
import { coverageFields, detectedCoverage } from '../coverage.mjs';
import { coverageTerm, expirationFromTerm } from '../dist/receipt-date.js';

test('recognizes a protection confirmation and keeps the term separate from expiration', () => {
  const text = ['> Protection Plan Price:', '> $10.99',
    '> Asurion 4 Year Office Equipment Protection Plan ($50 - $59.99)', '> Order # 1234-5678'].join('\n');
  const fields = detectedCoverage([text], '', 'Forwarded plan confirmation');
  assert.equal(fields.provider, 'Asurion');
  assert.equal(fields.plan, 'Asurion 4 Year Office Equipment Protection Plan');
  assert.equal(fields.term, '4 years');
  assert.equal(fields.ends, undefined);
  assert.equal(fields.orderNumber, '1234-5678');
});

test('ignores generic mentions of warranty and optional plans in a receipt', () => {
  const receipt = 'Order # 1234-5678\nKeyboard $49.99\nTotal $49.99\n' +
    'Extended warranty available\nSee the manufacturer warranty for terms.';
  assert.equal(detectedCoverage([receipt], 'Example Store', 'Order confirmation'), undefined);
});

test('uses a stated expiration ahead of a date estimated from a protection plan term', () => {
  const confirmation = 'Plan name: Four-year protection plan\nPlan purchase date: November 27, 2026';
  const estimate = coverageFields([confirmation]);
  assert.equal(estimate.term, '4 years');
  assert.equal(estimate.ends, '2030-11-27');
  assert.equal(estimate.endEstimated, true);
  const explicit = coverageFields([confirmation + '\nCoverage expires on November 26, 2030']);
  assert.equal(explicit.ends, '2030-11-26');
  assert.equal(explicit.endEstimated, false);
  const conflict = coverageFields([confirmation + '\nCoverage expires on November 26, 2030\nPlan end date: November 25, 2030']);
  assert.equal(conflict.ends, undefined);
  assert.equal(conflict.endConflict, true);
});

test('calculates calendar years and months from purchase or coverage start dates', () => {
  assert.equal(expirationFromTerm({ term: 'four years' }, '2026-11-27').ends, '2030-11-27');
  assert.equal(expirationFromTerm({ starts: '2026-12-01', term: '4 years' }, '2026-11-27').ends, '2030-12-01');
  assert.equal(expirationFromTerm({ purchased: '2025-01-31', term: '1 month' }).ends, '2025-02-28');
  assert.equal(expirationFromTerm({ starts: '2024-02-29', term: '1 year' }).ends, '2025-02-28');
  assert.equal(expirationFromTerm({ term: '4 years' }), undefined);
  assert.equal(coverageTerm('2 to 4 years'), undefined);
  assert.equal(coverageTerm('1.5 years'), undefined);
});
