import { BUDGET_PERIODS, CATEGORIES, CATEGORY_COLORS, centsFromInput, dateLabel, localDate, money } from './model.js';
import { fetchAccountData } from './account-session.js';

const monthsPerPeriod = { monthly: 1, quarterly: 3, semiannual: 6, annual: 12 };

export function budgetRange(period, budget, now = new Date()) {
  if (period === 'custom') return { from: budget.from, through: budget.through };
  const start = new Date(now);
  const end = new Date(now);
  const months = monthsPerPeriod[period];
  if (months) {
    const firstMonth = Math.floor(now.getMonth() / months) * months;
    start.setMonth(firstMonth, 1);
    end.setMonth(firstMonth + months, 0);
  } else if (period === 'weekly') {
    start.setDate(start.getDate() - (start.getDay() + 6) % 7);
    end.setTime(start.getTime());
    end.setDate(end.getDate() + 6);
  }
  return { from: localDate(start), through: localDate(end) };
}

export function periodSpending(purchases, period, now = new Date(), budget = {}) {
  const { from, through } = budgetRange(period, budget, now);
  const day = localDate(now);
  const categories = Object.fromEntries(CATEGORIES.map(name => [name, 0]));
  let spent = 0;
  for (const purchase of purchases) {
    if (purchase.countTowardsBudget === false || purchase.refundStatus === 'received' ||
        purchase.date < from || purchase.date > through || purchase.date > day) continue;
    spent += purchase.cents;
    categories[purchase.category] += purchase.cents;
  }
  return { spent, categories, from, through, active: day >= from && day <= through };
}

function limitsFor(budget) {
  const overall = budget.limit ?? Object.values(budget.categories).reduce((sum, cents) => sum + cents, 0);
  return [
    ...(overall ? [{ name: 'Overall', limit: overall }] : []),
    ...CATEGORIES.filter(name => budget.categories[name]).map(name => ({ name, limit: budget.categories[name] })),
  ];
}

export function budgetProgress(budgets, purchases, now = new Date()) {
  return Object.entries(BUDGET_PERIODS).flatMap(([period, title]) => {
    const budget = budgets[period];
    if (!budget) return [];
    const { spent, categories, ...range } = periodSpending(purchases, period, now, budget);
    return limitsFor(budget).map(limit => {
      const overall = limit.name === 'Overall';
      return {
        ...limit, ...range, period, title, spent: overall ? spent : categories[limit.name],
        breakdown: overall ? categories : { [limit.name]: categories[limit.name] },
        key: period + '/' + limit.name,
      };
    });
  });
}

function rangeLabel({ from, through }) {
  return from === through ? dateLabel(from, true) : dateLabel(from, true) + ' – ' + dateLabel(through, true);
}

function text(tag, value, className) {
  const element = document.createElement(tag);
  element.textContent = value;
  if (className) element.className = className;
  return element;
}

function progressChart({ name, limit, spent, breakdown }) {
  const slices = Object.entries(breakdown).filter(([, amount]) => amount > 0);
  const maximum = Math.max(limit, spent);
  let consumed = 0;
  const stops = slices.map(([category, amount]) => {
    const from = consumed / maximum * 100;
    consumed += amount;
    return CATEGORY_COLORS[category] + ' ' + from + '% ' + consumed / maximum * 100 + '%';
  });
  stops.push('#e5eeeb ' + consumed / maximum * 100 + '% 100%');
  const ring = text('div', '', 'budget-ring');
  ring.style.background = 'conic-gradient(' + stops.join(', ') + ')';
  ring.setAttribute('aria-label', name + ' budget used');
  ring.append(text('strong', Math.round(spent / limit * 100) + '%', spent > limit ? 'budget-over-limit' : ''));
  const figures = document.createElement('div');
  figures.append(text('strong', money(spent) + ' of ' + money(limit)),
    text('p', money(Math.abs(limit - spent)) + (spent > limit ? ' over budget' : ' remaining'),
      spent > limit ? 'budget-over-limit' : ''));
  if (name === 'Overall' && slices.length) {
    const legend = text('ul', '', 'budget-legend');
    for (const [category, amount] of slices) {
      const entry = text('li', category + ' ' + money(amount));
      entry.style.setProperty('--category-color', CATEGORY_COLORS[category]);
      legend.append(entry);
    }
    figures.append(legend);
  }
  const row = text('div', '', 'budget-breakdown');
  row.append(ring, figures);
  return row;
}

export function setupBudgets(getPurchases) {
  const get = id => document.getElementById(id);
  const view = get('budget-view');
  const form = get('budget-form');
  const period = form.elements.period;
  const mode = form.elements.mode;
  const overallInput = form.elements.limit;
  const categoryOptions = get('budget-options');
  const dialog = get('budget-dialog');
  const summary = get('budget-summary');
  const alerts = get('budget-alerts');
  const error = get('budget-error');
  const deleteError = get('budget-delete-error');
  const create = get('budget-create');
  const add = get('budget-add');
  const save = get('budget-save');
  const cancel = get('budget-cancel');
  let saved;
  let saving = false;
  let deleting = false;

  const categoryInputs = CATEGORIES.map(category => {
    const label = text('label', category + ' ($)');
    const input = overallInput.cloneNode();
    input.name = category;
    input.required = false;
    label.append(input);
    get('budget-categories').append(label);
    return input;
  });

  function categoryLimits() {
    return Object.fromEntries(categoryInputs.filter(input => input.value)
      .map(input => [input.name, centsFromInput(input.value)]));
  }

  function updateCategoryTotal() {
    const values = Object.values(categoryLimits());
    get('budget-derived-total').value = values.every(Number.isFinite)
      ? money(values.reduce((sum, cents) => sum + cents, 0))
      : '—';
  }

  function updateBudgetType() {
    const byCategory = mode.value === 'categories';
    get('budget-overall-limit').hidden = overallInput.disabled = byCategory;
    categoryOptions.hidden = !byCategory;
    for (const input of categoryInputs) input.disabled = !byCategory;
    if (byCategory) updateCategoryTotal();
  }

  function updateDates() {
    const custom = period.value === 'custom';
    get('budget-start-label').hidden = get('budget-end-label').hidden = !custom;
    form.elements.from.disabled = form.elements.through.disabled = !custom;
  }

  function openEditor(key) {
    if (deleting) return;
    const budget = saved[key];
    const available = Object.entries(BUDGET_PERIODS).filter(([name]) =>
      key ? name === key : !saved[name] || !limitsFor(saved[name]).length);
    if (!available.length) return;
    form.reset();
    period.replaceChildren(...available.map(([name, label]) => new Option(label, name, name === 'monthly', name === 'monthly')));
    error.hidden = true;
    get('budget-dialog-title').textContent = budget ? 'Edit budget' : 'Create budget';
    if (budget) {
      if (Object.keys(budget.categories).length) mode.value = 'categories';
      if (budget.limit) overallInput.value = (budget.limit / 100).toFixed(2);
      for (const [name, amount] of Object.entries(budget.categories)) form.elements.namedItem(name).value = (amount / 100).toFixed(2);
      form.elements.from.value = budget.from || '';
      form.elements.through.value = budget.through || '';
    }
    updateDates();
    updateBudgetType();
    dialog.showModal();
  }

  const deleteDialog = get('budget-delete-dialog');
  const keep = get('budget-keep');
  const confirmDelete = get('budget-delete-confirm');
  keep.addEventListener('click', () => deleteDialog.close());
  deleteDialog.addEventListener('cancel', event => { if (deleting) event.preventDefault(); });
  confirmDelete.addEventListener('click', async () => {
    if (deleting || !deleteDialog.open) return;
    const key = deleteDialog.dataset.period;
    deleting = keep.disabled = confirmDelete.disabled = true;
    deleteError.hidden = true;
    try {
      const response = await fetchAccountData('/api/budgets/' + key, { method: 'DELETE' });
      if (!response.ok) throw new Error();
      delete saved[key];
      deleteDialog.close();
      render();
      (add.hidden ? create : add).focus();
    } catch {
      deleteError.textContent = 'Could not delete the budget. Try again.';
      deleteError.hidden = false;
    } finally {
      deleting = keep.disabled = confirmDelete.disabled = false;
    }
  });

  function renderManager(plans) {
    const manager = get('budget-limits');
    manager.replaceChildren();
    create.hidden = plans.size > 0;
    add.hidden = plans.size === 0 || plans.size === Object.keys(BUDGET_PERIODS).length;
    for (const [key, limits] of plans) {
      const title = BUDGET_PERIODS[key];
      const row = text('article', '', 'budget-plan');
      const heading = text('div', '', 'budget-plan-heading');
      const labels = document.createElement('div');
      labels.append(text('h3', title), text('p', rangeLabel(limits[0]), 'muted-text'));
      const edit = text('button', 'Edit', 'button secondary');
      edit.type = 'button';
      edit.setAttribute('aria-label', 'Edit ' + title + ' budget');
      edit.addEventListener('click', () => openEditor(key));
      const remove = text('button', 'Delete', 'button danger');
      remove.type = 'button';
      remove.setAttribute('aria-label', 'Delete ' + title + ' budget');
      remove.addEventListener('click', () => {
        deleteError.hidden = true;
        deleteDialog.dataset.period = key;
        get('budget-delete-message').textContent = 'Remove your ' + title + ' budget and its limits? This cannot be undone. Your purchases will stay in your history.';
        deleteDialog.showModal();
      });
      const actions = text('div', '', 'budget-plan-actions');
      actions.append(edit, remove);
      heading.append(labels, actions);
      const charts = text('div', '', 'budget-plan-charts');
      for (const choice of limits) {
        const card = text('div', '', 'budget-limit-chart');
        card.append(text('h4', choice.name), progressChart(choice));
        charts.append(card);
      }
      row.append(heading, charts);
      manager.append(row);
    }
  }

  function render() {
    if (!saved) return;
    const choices = budgetProgress(saved, getPurchases());
    const plans = new Map();
    for (const choice of choices) {
      if (!plans.has(choice.period)) plans.set(choice.period, []);
      plans.get(choice.period).push(choice);
    }
    renderManager(plans);
    const overages = choices.filter(choice => choice.active && choice.spent > choice.limit)
      .map(choice => choice.title + ' · ' + choice.name + ' is ' + money(choice.spent - choice.limit) + ' over budget.');
    if (overages.join('\n') !== alerts.dataset.messages) {
      alerts.dataset.messages = overages.join('\n');
      alerts.replaceChildren();
      if (overages.length) {
        const list = document.createElement('ul');
        list.append(...overages.map(message => text('li', message)));
        alerts.append(text('strong', 'Budget alerts'), list);
      }
    }
    const previous = view.value;
    const overallBudgets = choices.filter(choice => choice.name === 'Overall');
    view.replaceChildren(...overallBudgets.map(budget => new Option(budget.title, budget.period)));
    const selected = overallBudgets.find(budget => budget.period === previous) ||
      overallBudgets.find(budget => budget.active && budget.period === 'monthly') ||
      overallBudgets.find(budget => budget.active) || overallBudgets[0];
    view.hidden = overallBudgets.length < 2;
    if (!selected) {
      summary.replaceChildren(text('p', 'Create a budget to track it here.'));
      return;
    }
    view.value = selected.period;
    summary.replaceChildren(text('p', (view.hidden ? selected.title + ' · ' : '') + rangeLabel(selected)));
    const chartRow = text('div', '', 'budget-overview-chart');
    chartRow.append(progressChart(selected));
    summary.append(chartRow);
    const categoryLimits = plans.get(selected.period).filter(choice => choice.name !== 'Overall');
    if (categoryLimits.length) {
      const list = text('ul', '', 'budget-legend');
      for (const { name, spent, limit } of categoryLimits) {
        const item = text('li', name + ' ' + money(spent) + ' of ' + money(limit), spent > limit ? 'budget-over-limit' : '');
        item.style.setProperty('--category-color', CATEGORY_COLORS[name]);
        list.append(item);
      }
      const key = document.createElement('div');
      key.append(text('h3', 'Category limits', 'budget-category-heading'), list);
      chartRow.append(key);
    }
  }

  create.addEventListener('click', () => openEditor());
  add.addEventListener('click', () => openEditor());
  period.addEventListener('change', updateDates);
  mode.addEventListener('change', updateBudgetType);
  categoryOptions.addEventListener('input', updateCategoryTotal);
  view.addEventListener('change', render);
  window.addEventListener('focus', render);
  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving) return;
    const key = period.value;
    const byCategory = mode.value === 'categories';
    period.disabled = mode.disabled = saving = save.disabled = cancel.disabled = true;
    error.hidden = true;
    const categories = byCategory ? categoryLimits() : {};
    const limit = byCategory ? null : centsFromInput(overallInput.value);
    const dates = key === 'custom' ? { from: form.elements.from.value, through: form.elements.through.value } : {};
    try {
      const response = await fetchAccountData('/api/budgets/' + key, { method: 'PUT',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ limit, categories, ...dates }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      saved[key] = data;
      render();
      dialog.close();
    } catch (failure) {
      error.hidden = false;
      error.textContent = failure.message || 'Could not save the budget.';
    } finally {
      period.disabled = mode.disabled = saving = save.disabled = cancel.disabled = false;
    }
  });
  return { render, async load() {
    try {
      const response = await fetchAccountData('/api/budgets');
      if (!response.ok) throw new Error();
      saved = await response.json();
      create.disabled = false;
      render();
    } catch {
      get('budget-limits').textContent = summary.textContent = 'Could not load your budgets. Reopen PurchasePilot to try again.';
    }
  } };
}
