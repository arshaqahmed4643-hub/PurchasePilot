import { BUDGET_PERIODS, CATEGORIES, categoryColor, categoryLimitTotal, centsFromInput, dateLabel, explicitBudgetLimit, localDate, money } from './model.js';
import { fetchAccountData } from './account-session.js';
import { purchaseSpending } from './refund-model.js';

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

export function periodSpending(purchases, period, now = new Date(), budget = {}, spending = purchaseSpending) {
  const { from, through } = budgetRange(period, budget, now);
  const day = localDate(now);
  const categories = new Map([...CATEGORIES, ...Object.keys(budget.categories || {})].map(name => [name, 0]));
  let spent = 0;
  for (const purchase of purchases) {
    if (purchase.countTowardsBudget === false || purchase.excludedBudgetIds?.includes(budget.id ?? period) ||
        purchase.date < from || purchase.date > through || purchase.date > day) continue;
    const cents = spending(purchase);
    spent += cents;
    categories.set(purchase.category, (categories.get(purchase.category) || 0) + cents);
  }
  return { spent, categories: Object.fromEntries(categories), from, through, active: day >= from && day <= through };
}

function limitsFor(budget) {
  const overall = explicitBudgetLimit(budget) ?? categoryLimitTotal(budget.categories);
  return [
    ...(overall || Object.keys(budget.categories).length ? [{ name: 'Overall', limit: overall }] : []),
    ...Object.entries(budget.categories).map(([name, limit]) => ({ name, limit })),
  ];
}

export function budgetProgress(budgets, purchases, now = new Date(), spending) {
  return Object.entries(BUDGET_PERIODS).flatMap(([period, title]) => {
    const budget = budgets[period];
    if (!budget) return [];
    const { spent, categories, ...range } = periodSpending(purchases, period, now, budget, spending);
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
  const maximum = Math.max(limit, spent, 1);
  let consumed = 0;
  const stops = slices.map(([category, amount]) => {
    const from = consumed / maximum * 100;
    consumed += amount;
    return categoryColor(category) + ' ' + from + '% ' + consumed / maximum * 100 + '%';
  });
  stops.push('#e5eeeb ' + consumed / maximum * 100 + '% 100%');
  const ring = text('div', '', 'budget-ring');
  ring.style.background = 'conic-gradient(' + stops.join(', ') + ')';
  ring.setAttribute('aria-label', name + ' budget used');
  const used = limit ? Math.round(spent / limit * 100) + '%' : spent > 0 ? 'Over' : '0%';
  ring.append(text('strong', used, spent > limit ? 'budget-over-limit' : ''));
  const figures = document.createElement('div');
  figures.append(text('strong', money(spent) + ' of ' + money(limit)),
    text('p', money(Math.abs(limit - spent)) + (spent > limit ? ' over budget' : ' remaining'),
      spent > limit ? 'budget-over-limit' : ''));
  if (name === 'Overall' && slices.length) {
    const legend = text('ul', '', 'budget-legend');
    for (const [category, amount] of slices) {
      const entry = text('li', category + ' ' + money(amount));
      entry.style.setProperty('--category-color', categoryColor(category));
      legend.append(entry);
    }
    figures.append(legend);
  }
  const row = text('div', '', 'budget-breakdown');
  row.append(ring, figures);
  return row;
}

export function setupBudgets(getPurchases, spending, { getCategories, onCategoriesChange }) {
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
  let fixedOverall;
  const categoryInputs = new Map();
  const categoryDialog = get('custom-category-dialog');
  const categoryForm = get('custom-category-form');
  const categoryError = get('custom-category-error');
  const limitDialog = get('budget-category-dialog');
  const limitForm = get('budget-category-form');
  const limitError = get('budget-category-error');
  let editingLimit;

  function addCategoryInputs(additional = []) {
    for (const category of [...getCategories(), ...additional]) {
      if (categoryInputs.has(category)) continue;
      const label = text('label', category + ' ($)');
      const input = overallInput.cloneNode();
      input.removeAttribute('name');
      input.min = '0';
      input.required = false;
      input.disabled = mode.value !== 'categories';
      label.append(input);
      get('budget-categories').append(label);
      categoryInputs.set(category, input);
    }
  }

  function categoryLimits() {
    return Object.fromEntries([...categoryInputs].filter(([, input]) => input.value !== '')
      .map(([name, input]) => [name, centsFromInput(input.value)]));
  }

  function updateCategoryTotal() {
    const total = fixedOverall ?? categoryLimitTotal(categoryLimits());
    get('budget-derived-total').value = Number.isFinite(total) ? money(total) : '—';
  }

  function updateBudgetType() {
    const byCategory = mode.value === 'categories';
    get('budget-overall-limit').hidden = overallInput.disabled = byCategory;
    categoryOptions.hidden = !byCategory;
    for (const input of categoryInputs.values()) input.disabled = !byCategory;
    if (byCategory) updateCategoryTotal();
  }

  function updateDates() {
    const custom = period.value === 'custom';
    get('budget-start-label').hidden = get('budget-end-label').hidden = !custom;
    form.elements.from.disabled = form.elements.through.disabled = !custom;
  }

  function openEditor(key, draft) {
    if (deleting || saving) return;
    const budget = saved[key];
    const available = Object.entries(BUDGET_PERIODS).filter(([name]) =>
      key ? name === key : !saved[name] || !limitsFor(saved[name]).length);
    if (!available.length) return false;
    addCategoryInputs(Object.keys(budget?.categories || {}));
    form.reset();
    period.replaceChildren(...available.map(([name, label]) => new Option(label, name, name === 'monthly', name === 'monthly')));
    error.hidden = true;
    fixedOverall = null;
    get('budget-dialog-title').textContent = budget ? 'Edit budget' : 'Create budget';
    if (budget) {
      if (Object.keys(budget.categories).length) {
        mode.value = 'categories';
        fixedOverall = explicitBudgetLimit(budget);
      }
      if (budget.limit) overallInput.value = (budget.limit / 100).toFixed(2);
      for (const [name, amount] of Object.entries(budget.categories)) {
        const input = categoryInputs.get(name);
        if (input) input.value = (amount / 100).toFixed(2);
      }
      form.elements.from.value = budget.from || '';
      form.elements.through.value = budget.through || '';
    }
    if (draft?.amount != null && mode.value === 'overall') {
      overallInput.value = draft.amount;
    }
    if (key === 'custom') {
      if (draft?.from) form.elements.from.value = draft.from;
      if (draft?.through) form.elements.through.value = draft.through;
    }
    updateDates();
    updateBudgetType();
    if (draft?.amount != null && mode.value === 'categories') {
      error.textContent = 'This budget uses category limits. Review those limits or explicitly switch to an overall budget.';
      error.hidden = false;
    }
    dialog.showModal();
    return true;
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

  function openCategoryDialog() {
    if (saving || deleting || categoryDialog.open) return;
    categoryForm.reset();
    categoryError.hidden = true;
    categoryDialog.showModal();
  }

  function openLimitEditor(period, category) {
    const budget = saved[period];
    if (deleting || saving || !budget || !Object.hasOwn(budget.categories, category)) return;
    editingLimit = { period, category, id: budget.id ?? period };
    get('budget-category-title').textContent = 'Edit ' + category + ' limit';
    get('budget-category-period').textContent = BUDGET_PERIODS[period] + ' budget';
    limitForm.elements.amount.value = (budget.categories[category] / 100).toFixed(2);
    limitError.hidden = true;
    limitDialog.showModal();
    limitForm.elements.amount.select();
  }

  function saveDialog(form, dialog, error, commit) {
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (saving) return;
      const values = Object.fromEntries(new FormData(form));
      const controls = [...form.elements];
      saving = true;
      for (const control of controls) control.disabled = true;
      error.hidden = true;
      try {
        const afterClose = await commit(values);
        dialog.close();
        afterClose?.();
      } catch (failure) {
        error.textContent = failure.message || 'Could not save your changes.';
        error.hidden = false;
      } finally {
        saving = false;
        for (const control of controls) control.disabled = false;
      }
    });
    dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  }

  async function saveJson(url, method, data) {
    const response = await fetchAccountData(url, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result;
  }

  get('budget-category-add').addEventListener('click', openCategoryDialog);
  get('budget-category-add-inline').addEventListener('click', openCategoryDialog);
  get('custom-category-cancel').addEventListener('click', () => categoryDialog.close());
  get('budget-category-cancel').addEventListener('click', () => limitDialog.close());
  saveDialog(categoryForm, categoryDialog, categoryError, async ({ categoryName }) => {
    const previous = new Set(getCategories());
    const categories = await saveJson('/api/categories', 'POST', { name: categoryName });
    onCategoriesChange(categories);
    const name = categories.find(name => !previous.has(name));
    if (dialog.open) {
      addCategoryInputs();
      return () => categoryInputs.get(name)?.focus();
    }
    const status = get('budget-category-status');
    status.textContent = name + ' is available on purchases. Edit a category budget to set its limit.';
    status.hidden = false;
  });
  saveDialog(limitForm, limitDialog, limitError, async ({ amount }) => {
    const { period, id, category } = editingLimit;
    saved[period] = await saveJson('/api/budgets/' + period, 'PATCH', { id, category, amount: centsFromInput(amount) });
    render();
    return () => get('budget-limits').querySelectorAll('[data-category]').forEach(card => {
      if (card.dataset.category === category && card.dataset.period === period) card.querySelector('button').focus();
    });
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
        const title = text('h4', choice.name);
        if (choice.name === 'Overall') card.append(title);
        else {
          card.dataset.category = choice.name;
          card.dataset.period = choice.period;
          const heading = text('div', '', 'budget-category-heading-row');
          const editLimit = text('button', 'Edit limit', 'link-button');
          editLimit.type = 'button';
          editLimit.setAttribute('aria-label', 'Edit ' + choice.name + ' limit in ' + choice.title + ' budget');
          editLimit.addEventListener('click', () => openLimitEditor(choice.period, choice.name));
          heading.append(title, editLimit);
          card.append(heading);
        }
        card.append(progressChart(choice));
        charts.append(card);
      }
      row.append(heading, charts);
      manager.append(row);
    }
  }

  function render() {
    if (!saved) return;
    const choices = budgetProgress(saved, getPurchases(), new Date(), spending);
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
        item.style.setProperty('--category-color', categoryColor(name));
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
    const limit = byCategory ? fixedOverall : centsFromInput(overallInput.value);
    const dates = key === 'custom' ? { from: form.elements.from.value, through: form.elements.through.value } : {};
    try {
      const data = await saveJson('/api/budgets/' + key, 'PUT', { limit, categories, ...dates });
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
  return { render, openEditor, choices: () => saved && Object.entries(BUDGET_PERIODS).flatMap(([period, label]) => {
    const budget = saved[period];
    return budget && limitsFor(budget).length ? [{ id: budget.id ?? period, label }] : [];
  }), async load() {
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
