import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { handleApi } from '../api.mjs';
import { isRecord } from '../dist/model.js';
import { openStorage } from '../storage.mjs';

globalThis.window = new EventTarget();
const { budgetProgress } = await import('../dist/budgets.js');
delete globalThis.window;

test('saves zero-dollar category limits and tracks any spending against them', async () => {
  const budgets = {};
  const storage = {
    saveBudget(period, budget) { budgets[period] = budget; },
    listBudgets() { return budgets; },
    deleteBudget(period) { delete budgets[period]; },
  };
  async function request(method, value) {
    let status, data;
    const req = Object.assign(Readable.from(value ? [Buffer.from(JSON.stringify(value))] : []), { method, headers: {} });
    await handleApi(req, {
      writeHead(code) { status = code; return this; },
      end(body) { if (body) data = JSON.parse(body); },
    }, storage, method === 'GET' ? '/api/budgets' : '/api/budgets/monthly');
    return { status, data };
  }
  const created = await request('PUT', { limit: null, categories: { Home: 0, Food: 7500 } });
  assert.equal(created.status, 200);
  const { id } = created.data;
  assert.ok(id);
  assert.deepEqual((await request('GET')).data.monthly, { id, limit: 7500, categories: { Home: 0, Food: 7500 } });
  assert.equal((await request('PUT', { limit: null, categories: { Home: 0 } })).status, 200);
  assert.equal((await request('PUT', { limit: null, categories: { Home: -1 } })).status, 400);
  assert.equal((await request('PUT', { limit: 0, categories: {} })).status, 400);
  const saved = (await request('GET')).data;
  assert.deepEqual(saved.monthly, { id, limit: 0, categories: { Home: 0 } });
  const now = new Date(2025, 10, 4);
  const purchase = { date: '2025-11-03', category: 'Home', cents: 1234 };
  assert.deepEqual(budgetProgress(saved, [purchase], now).map(({ name, limit, spent }) => [name, limit, spent]), [
    ['Overall', 0, 1234],
    ['Home', 0, 1234],
  ]);
  assert.equal((await request('DELETE')).status, 204);
  const recreated = await request('PUT', { limit: null, categories: { Home: 0 } });
  assert.notEqual(recreated.data.id, id);
  budgets.monthly = { limit: 100, categories: {} };
  assert.equal((await request('PUT', { limit: 200, categories: {} })).data.id, 'monthly');
});

test('scopes exclusions to a specific budget while keeping the legacy all-budgets switch', () => {
  const monthly = 'e2b93620-f132-404c-83ac-f44cbeeb7327';
  const budgets = {
    monthly: { id: monthly, limit: 10000, categories: {} },
    annual: { limit: 10000, categories: {} },
  };
  const base = {
    id: 'purchase', item: 'Keyboard', store: 'Example Store', date: '2025-11-03', category: 'Electronics',
    cents: 1000, notes: '', payment: '', returned: false,
  };
  const separate = { ...base, excludedBudgetIds: [monthly] };
  const all = { ...base, countTowardsBudget: false };
  const legacy = { ...base, excludedBudgetIds: ['annual'] };
  const now = new Date(2025, 10, 4);
  const spent = purchase => budgetProgress(budgets, [purchase], now).map(row => row.spent);
  assert.ok(isRecord(separate));
  assert.ok(isRecord(legacy));
  assert.ok(!isRecord({ ...base, excludedBudgetIds: [monthly, monthly] }));
  assert.ok(!isRecord({ ...base, excludedBudgetIds: ['not a budget ID'] }));
  assert.deepEqual(spent(separate), [0, 1000]);
  assert.deepEqual(spent(all), [0, 0]);
  assert.deepEqual(spent(legacy), [1000, 0]);
  assert.deepEqual(spent(base), [1000, 1000]);
});

test('uses custom categories in purchases and edits individual limits without losing Overall', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'purchasepilot-budget-categories-'));
  const storage = openStorage(directory);
  t.after(() => { storage.close(); rmSync(directory, { recursive: true }); });
  async function request(method, path, value) {
    let status, data;
    const req = Object.assign(Readable.from(value ? [Buffer.from(JSON.stringify(value))] : []), {
      method, headers: { 'content-type': 'application/json' },
    });
    await handleApi(req, {
      writeHead(code) { status = code; return this; },
      end(body) { if (body) data = JSON.parse(body); },
    }, storage, path);
    return { status, data };
  }
  assert.equal((await request('POST', '/api/categories', { name: '  Pet   Care ' })).status, 201);
  assert.equal((await request('POST', '/api/categories', { name: 'pet care' })).status, 409);
  assert.equal((await request('POST', '/api/categories', { name: 'Overall' })).status, 400);
  assert.equal((await request('POST', '/api/categories', { name: '__proto__' })).status, 400);
  assert.equal((await request('GET', '/api/categories')).data.at(-1), 'Pet Care');
  assert.equal((await request('PATCH', '/api/settings', { defaultCategory: 'Pet Care' })).status, 200);

  const purchase = {
    id: 'purchase', item: 'Pet supplies', store: 'Example Store', date: '2025-11-03', category: 'Pet Care',
    cents: 2300, notes: '', payment: '', returned: false,
  };
  assert.equal((await request('PUT', '/api/purchases', [purchase, {
    ...purchase, id: 'unbudgeted', category: 'Other', cents: 300,
  }])).status, 200);
  assert.equal((await request('PUT', '/api/purchases', [{ ...purchase, category: 'Unknown category' }])).status, 400);
  const monthly = '/api/budgets/monthly';
  const created = await request('PUT', monthly, { limit: null, categories: { Food: 5000, 'Pet Care': 0 } });
  assert.equal(created.status, 200);
  assert.equal(created.data.limit, 5000);
  const { id } = created.data;
  const update = (category, amount) => request('PATCH', monthly, { id, category, amount });
  assert.equal((await update('Pet Care', -1)).status, 400);
  assert.equal((await update('Overall', 0)).status, 400);
  assert.equal((await update('Pet Care', 2500)).data.limit, 7500);
  assert.equal((await update('Pet Care', 0)).data.limit, 5000);
  assert.equal((await update('Food', 0)).data.limit, 0);
  const budgets = (await request('GET', '/api/budgets')).data;
  assert.deepEqual(budgets.monthly.categories, { Food: 0, 'Pet Care': 0 });
  const purchases = (await request('GET', '/api/purchases')).data;
  const progress = budgetProgress(budgets, purchases, new Date(2025, 10, 4));
  assert.deepEqual(progress.map(({ name, limit, spent }) => [name, limit, spent]), [
    ['Overall', 0, 2600], ['Food', 0, 0], ['Pet Care', 0, 2300],
  ]);
  assert.equal(progress[0].breakdown['Pet Care'], 2300);
  assert.equal(progress[0].breakdown.Other, 300);

  const fixed = await request('PUT', '/api/budgets/weekly', { limit: 5000, categories: { 'Pet Care': 0 } });
  assert.equal(fixed.status, 200);
  const editFixed = amount => request('PATCH', '/api/budgets/weekly', { id: fixed.data.id, category: 'Pet Care', amount });
  assert.equal((await editFixed(5001)).status, 400);
  assert.equal((await editFixed(1600)).data.limit, 5000);
});
