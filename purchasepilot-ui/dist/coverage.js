import { dateLabel, today } from './model.js';
import { downloadSensitive, fetchAccountData, requireSensitiveAccess } from './account-session.js';

export function setupCoverage({ make, getPurchases, onChange, openPurchase }) {
  const get = id => document.getElementById(id);
  const dialog = get('coverage-dialog');
  const form = get('coverage-form');
  const fields = get('coverage-fields');
  const picker = get('coverage-upload');
  const feedback = get('coverage-feedback');
  const submit = get('save-coverage');
  const excerpts = get('coverage-excerpts');
  const download = get('coverage-download');
  download.addEventListener('click', downloadSensitive);
  const names = ['plan', 'provider', 'product', 'planNumber', 'orderNumber', 'starts', 'ends', 'purchaseId'];
  let records = [];
  let loaded = false;
  let editing;
  let file;
  let scanVersion = 0;
  let saving = false;

  const fileUrl = id => '/api/coverage/' + encodeURIComponent(id) + '/file';

  async function request(url, options) {
    const response = await fetchAccountData(url, options);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result;
  }

  function render() {
    const list = get('coverage-list');
    list.replaceChildren();
    if (!records.length) {
      list.append(make('p', '', 'Import a protection plan confirmation to track its coverage here.'));
      return;
    }
    for (const record of records) {
      const purchase = getPurchases().find(item => item.id === record.purchaseId);
      const entry = make('article', 'coverage-entry');
      const description = make('div');
      const dates = record.ends
        ? (record.ends < today() ? 'Expired ' : 'Expires ') + dateLabel(record.ends, true)
        : 'Expiration date not set';
      description.append(make('h3', '', record.plan),
        make('p', '', [record.provider, dates].filter(Boolean).join(' · ')),
        make('p', '', purchase ? purchase.item : [record.product, 'No linked purchase'].filter(Boolean).join(' · ')));
      const actions = make('div', 'coverage-entry-actions');
      const edit = make('button', 'button secondary', 'Edit coverage');
      edit.type = 'button';
      edit.addEventListener('click', () => open(record));
      const original = make('a', 'button secondary', 'Download confirmation');
      original.href = fileUrl(record.id);
      original.download = record.name;
      original.addEventListener('click', downloadSensitive);
      actions.append(edit, original);
      if (purchase) {
        const view = make('button', 'button secondary', 'View purchase');
        view.type = 'button';
        view.addEventListener('click', () => openPurchase(purchase.id));
        actions.append(view);
      }
      entry.append(description, actions);
      list.append(entry);
    }
  }

  function fillDetails(details, purchaseId) {
    const select = form.elements.purchaseId;
    const purchases = getPurchases();
    select.replaceChildren(new Option('Link later', ''));
    for (const item of [...purchases].sort((a, b) => b.date.localeCompare(a.date))) {
      select.add(new Option([item.item, item.store, dateLabel(item.date, true)].join(' · '), item.id));
    }
    for (const name of names) form.elements.namedItem(name).value = details[name] || '';
    // Older records can still be reviewed after the linked purchase has been deleted.
    select.value = purchases.some(item => item.id === purchaseId) ? purchaseId : '';
  }

  function open(record) {
    editing = record;
    file = undefined;
    scanVersion++;
    form.reset();
    get('coverage-dialog-title').textContent = record ? 'Edit Coverage' : 'Import Coverage';
    get('coverage-source').hidden = Boolean(record);
    picker.disabled = Boolean(record);
    feedback.textContent = '';
    get('coverage-match').textContent = '';
    excerpts.hidden = true;
    excerpts.open = false;
    get('coverage-text').textContent = '';
    download.hidden = !record;
    if (record) {
      download.href = fileUrl(record.id);
      download.download = record.name;
      fillDetails(record, record.purchaseId);
    }
    submit.disabled = fields.disabled = fields.hidden = !record;
    dialog.showModal();
  }

  picker.addEventListener('change', async () => {
    const version = ++scanVersion;
    const candidate = picker.files[0];
    file = undefined;
    submit.disabled = fields.disabled = fields.hidden = true;
    excerpts.hidden = true;
    get('coverage-match').textContent = '';
    feedback.textContent = '';
    if (!candidate) return;
    feedback.textContent = 'Reading the confirmation…';
    try {
      const body = new FormData();
      body.append('file', candidate);
      const extracted = await request('/api/coverage/scan', { method: 'POST', body });
      if (!dialog.open || version !== scanVersion) return;
      file = candidate;
      const { suggestedPurchaseId, excerpts: text } = extracted;
      fillDetails(extracted, '');
      const suggestion = getPurchases().find(item => item.id === suggestedPurchaseId);
      const match = get('coverage-match');
      if (suggestion) {
        const use = make('button', 'link-button', 'Link suggested purchase');
        use.type = 'button';
        use.addEventListener('click', () => {
          form.elements.purchaseId.value = suggestion.id;
          match.textContent = '';
        });
        match.replaceChildren('Suggested purchase: ' + suggestion.item + ' (' + dateLabel(suggestion.date, true) + '). ', use);
      }
      excerpts.hidden = !text;
      get('coverage-text').textContent = text || '';
      feedback.textContent = text
        ? 'Review the details before saving.'
        : 'No readable confirmation text was found. You can enter the details and keep the original file.';
      submit.disabled = fields.disabled = fields.hidden = false;
      form.elements.plan.focus();
    } catch (error) {
      if (dialog.open && version === scanVersion) feedback.textContent = error.message || 'Could not read the confirmation.';
      if (dialog.open && version === scanVersion) picker.value = '';
    }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || (!editing && !file)) return;
    const data = new FormData(form);
    const details = JSON.stringify(Object.fromEntries(data));
    if (file) {
      data.append('file', file);
      data.append('details', details);
    }
    saving = submit.disabled = picker.disabled = fields.disabled = true;
    for (const id of ['close-coverage', 'coverage-cancel']) get(id).disabled = true;
    feedback.textContent = 'Saving coverage…';
    try {
      const saved = await request(editing ? '/api/coverage/' + encodeURIComponent(editing.id) : '/api/coverage',
        editing ? { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: details } : { method: 'POST', body: data });
      records = editing ? records.map(record => record.id === saved.id ? saved : record) : [saved, ...records];
      get('coverage-status').textContent = 'Coverage saved.';
      dialog.close();
      render();
      onChange();
    } catch (error) {
      feedback.textContent = error.message || 'Could not save coverage.';
    } finally {
      saving = submit.disabled = fields.disabled = false;
      picker.disabled = Boolean(editing);
      for (const id of ['close-coverage', 'coverage-cancel']) get(id).disabled = false;
    }
  });

  get('import-coverage').addEventListener('click', () => open());
  for (const id of ['close-coverage', 'coverage-cancel']) get(id).addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });

  return {
    async refresh() {
      try {
        records = await request('/api/coverage');
        loaded = true;
      }
      catch { get('coverage-status').textContent = 'Could not load protection plans.'; }
      render();
    },
    render,
    list: () => records,
    isLoaded: () => loaded,
    async openById(id) {
      const record = records.find(item => item.id === id);
      if (record && await requireSensitiveAccess() && !dialog.open) open(record);
    },
  };
}
