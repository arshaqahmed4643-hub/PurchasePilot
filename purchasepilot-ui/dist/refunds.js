import { centsFromInput, dateLabel, money, purchaseLabel, today } from './model.js';
import { fetchAccountData } from './account-session.js';
import { linkRefunds, purchaseSpending, refundAction, refundStatuses } from './refund-model.js';

export function setupRefunds({ make, getPurchases, onChange, notify, openPurchase }) {
  const get = id => document.getElementById(id);
  const dialog = get('refund-dialog');
  const purchaseSelect = get('refund-purchase');
  const dateInput = get('refund-received-date');
  const detailsForm = get('refund-details-form');
  const linkButton = get('refund-save-link');
  const receivedForm = get('refund-received-form');
  const upload = get('refund-upload');
  const uploadButton = get('refund-import');
  const feedback = get('refund-feedback');
  const error = get('refund-edit-error');
  let records = [];
  let linked = [];
  let byPurchase = new Map();
  let selected;
  let loaded = false;
  let request = 0;
  let initialDetails;

  const label = refund => refund.item || (refund.purchase && purchaseLabel(refund.purchase)) || refund.topic;
  const amountLabel = refund => refund.cents != null ? money(refund.cents) :
    refund.purchase && !refund.legacy ? 'Amount unconfirmed · ' + money(refund.purchase.cents) + ' purchase' : 'Amount unconfirmed';
  const active = refund => refund.status === 'requested' || refund.status === 'pending';
  const date = value => dateLabel(value, true);
  function estimate(refund) {
    if (!refund.expectedBy) return refund.expectedFrom ? 'From ' + date(refund.expectedFrom) : '';
    if (refund.expectedFrom && refund.expectedFrom !== refund.expectedBy) {
      return dateLabel(refund.expectedFrom) + ' – ' + date(refund.expectedBy);
    }
    return date(refund.expectedBy);
  }

  function open(id) {
    const refund = linked.find(item => item.id === id);
    if (!refund) return;
    if (refund.legacy) {
      openPurchase(refund.purchase.id);
      return;
    }
    selected = id;
    get('refund-dialog-title').textContent = label(refund);
    const details = get('refund-dialog-details');
    details.replaceChildren(cardDetails(refund, false));
    if (refund.purchase) {
      const viewPurchase = make('button', 'link-button', 'View linked purchase');
      viewPurchase.type = 'button';
      viewPurchase.addEventListener('click', () => {
        dialog.close();
        openPurchase(refund.purchase.id);
      });
      details.append(viewPurchase);
    }
    purchaseSelect.replaceChildren(make('option', '', 'No linked purchase'));
    purchaseSelect.options[0].value = '';
    for (const purchase of [...getPurchases()].sort((a, b) => b.date.localeCompare(a.date))) {
      const option = make('option', '', [purchaseLabel(purchase), purchase.store, money(purchase.cents), date(purchase.date)].join(' · '));
      option.value = purchase.id;
      purchaseSelect.append(option);
    }
    purchaseSelect.value = refund.purchase?.id || '';
    get('refund-link-note').textContent = [refund.auto && 'Automatically matched to this purchase.',
      refund.status !== 'closed' && refund.cents == null && 'With a linked purchase, an unspecified refund amount counts as a full refund in spending totals.']
      .filter(Boolean).join(' ');
    linkButton.disabled = true;
    dateInput.value = refund.receivedOn || today();
    dateInput.max = today();
    for (const field of detailsForm.querySelectorAll('input')) {
      field.value = field.name === 'cents'
        ? refund.cents == null ? '' : (refund.cents / 100).toFixed(2)
        : refund[field.name] || '';
      if (['requestedOn', 'initiatedOn'].includes(field.name)) field.max = today();
    }
    initialDetails = readDetails();
    get('refund-undo-received').hidden = !refund.manuallyReceived;
    get('refund-mark-received').textContent = refund.status === 'received' ? 'Update confirmation' : 'Mark as received';
    error.textContent = '';
    if (!dialog.open) dialog.showModal();
  }

  function cardDetails(refund, compact) {
    const body = make('div', 'refund-details');
    const summary = make('p', '', [refund.merchant, refund.item && refund.topic !== refund.item ? refund.topic : '',
      refund.status === 'received' ? '' : refund.detail].filter(Boolean).join(' · '));
    if (summary.textContent) body.append(summary);
    const info = make('dl', 'refund-facts');
    const values = [['Amount', amountLabel(refund)]];
    if (refund.status === 'received') values.push(['Received', refund.receivedOn ? date(refund.receivedOn) : 'Date unconfirmed']);
    else {
      if ((!compact || !refund.initiatedOn) && refund.requestedOn) values.push(['Requested', date(refund.requestedOn)]);
      if (refund.initiatedOn) values.push(['Initiated', date(refund.initiatedOn)]);
      if (active(refund) && estimate(refund)) values.push(['Expected', estimate(refund)]);
    }
    if (!compact && refund.purchase) values.push(['Purchase', purchaseLabel(refund.purchase) + (refund.auto ? ' · Auto-matched' : '')]);
    for (const [name, value] of values) {
      const pair = make('div');
      pair.append(make('dt', '', name), make('dd', '', value));
      info.append(pair);
    }
    body.append(info);
    const action = refundAction(refund);
    if (action) {
      const note = make('p', 'refund-action-note');
      note.append(make('strong', '', 'Action required'), document.createTextNode(' ' + action));
      body.append(note);
    }
    if (!compact && active(refund) && refund.followUp && action !== refund.followUp) {
      body.append(make('p', '', refund.followUp + '.'));
    }
    return body;
  }

  function fill(host, items, empty, compact = false) {
    host.replaceChildren();
    if (!items.length) {
      host.append(make('p', 'muted-text', loaded ? empty : 'Refunds are unavailable.'));
      return;
    }
    for (const refund of items) {
      const card = make('article', 'refund-card');
      const heading = make('div', 'refund-card-heading');
      const title = make('button', 'link-button', label(refund));
      title.type = 'button';
      title.setAttribute('aria-label', (refund.legacy ? 'Edit purchase for ' : 'Edit refund for ') + label(refund));
      title.addEventListener('click', () => open(refund.id));
      const badge = make('span', 'refund-badge ' + refund.status, refundStatuses[refund.status]);
      heading.append(title, badge);
      card.append(heading, cardDetails(refund, compact));
      host.append(card);
    }
  }

  function render() {
    const purchases = getPurchases();
    linked = linkRefunds(records, purchases);
    byPurchase = new Map();
    for (const refund of linked) {
      if (!refund.purchase || refund.status === 'closed') continue;
      const items = byPurchase.get(refund.purchase.id) || [];
      items.push(refund);
      byPurchase.set(refund.purchase.id, items);
    }
    linked.push(...purchases.filter(purchase => purchase.returned &&
      !(byPurchase.get(purchase.id) || []).some(refund => refund.status === 'received' || purchase.refundStatus !== 'received'))
      .map(purchase => ({
        id: 'return:' + purchase.id, purchase, legacy: true, item: purchaseLabel(purchase),
        merchant: purchase.store, cents: purchase.cents, status: purchase.refundStatus === 'received' ? 'received' : 'pending',
      })));
    const upcoming = linked.filter(active).sort((a, b) => Number(Boolean(refundAction(b))) - Number(Boolean(refundAction(a))) ||
      (b.lastUpdated || '').localeCompare(a.lastUpdated || ''));
    const past = linked.filter(refund => refund.status === 'received')
      .sort((a, b) => (b.receivedOn || '').localeCompare(a.receivedOn || ''));
    const closed = linked.filter(refund => refund.status === 'closed');
    fill(get('refund-active-list'), upcoming, 'No refunds in progress.');
    fill(get('refund-history-list'), past, 'No received refunds yet.');
    get('refund-closed').hidden = !closed.length;
    fill(get('refund-closed-list'), closed, '');
    fill(get('dashboard-refund-list'), upcoming.slice(0, 3), 'No refunds in progress.', true);
    get('dashboard-refund-all').textContent = upcoming.length > 3 ? 'View all ' + upcoming.length + ' refunds' : 'View refunds';
  }

  async function load() {
    const version = ++request;
    try {
      const response = await fetchAccountData('/api/refunds');
      if (!response.ok) throw new Error('Could not load refunds.');
      const data = await response.json();
      if (version === request) {
        records = data;
        loaded = true;
      }
    } catch {
      if (!loaded) feedback.textContent = 'Could not load refunds. Try reopening PurchasePilot.';
    }
  }

  async function update(changes) {
    const id = selected;
    if (!id || dialog.dataset.saving) return;
    dialog.dataset.saving = 'true';
    const controls = [...dialog.querySelectorAll('button, input, select')];
    const disabled = controls.map(control => control.disabled);
    controls.forEach(control => { control.disabled = true; });
    error.textContent = '';
    try {
      const response = await fetchAccountData('/api/refunds/' + id, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(changes),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      ++request;
      records = result;
      loaded = true;
      onChange();
      dialog.close();
      notify('Refund updated.');
    } catch (failure) {
      error.textContent = failure.message || 'Could not update this refund.';
    } finally {
      controls.forEach((control, index) => { control.disabled = disabled[index]; });
      delete dialog.dataset.saving;
    }
  }

  get('refund-dialog-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (dialog.dataset.saving) event.preventDefault(); });
  purchaseSelect.addEventListener('change', () => { linkButton.disabled = false; });
  linkButton.addEventListener('click', () => update({ purchaseId: purchaseSelect.value || null }));
  function readDetails() {
    return Object.fromEntries([...new FormData(detailsForm)].map(([name, value]) =>
      [name, value.trim() ? name === 'cents' ? centsFromInput(value) : value.trim() : null]));
  }
  function detailChanges() {
    return Object.fromEntries(Object.entries(readDetails()).filter(([name, value]) => value !== initialDetails[name]));
  }
  detailsForm.addEventListener('submit', event => {
    event.preventDefault();
    const changes = detailChanges();
    if (Object.keys(changes).length) void update(changes);
    else dialog.close();
  });
  get('refund-undo-received').addEventListener('click', () => update({ receivedOn: null }));
  receivedForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!detailsForm.reportValidity()) return;
    void update({ ...detailChanges(), receivedOn: dateInput.value,
      ...(!linkButton.disabled && { purchaseId: purchaseSelect.value || null }) });
  });
  uploadButton.addEventListener('click', () => upload.click());
  upload.addEventListener('change', async () => {
    const files = [...upload.files];
    upload.value = '';
    if (!files.length) return;
    uploadButton.disabled = true;
    feedback.textContent = 'Reading refund emails…';
    const messages = [];
    let saved = 0;
    for (const file of files) {
      try {
        const response = await fetchAccountData('/api/refunds', {
          method: 'POST', headers: { 'Content-Type': 'message/rfc822', 'X-Receipt-Name': encodeURIComponent(file.name) }, body: file,
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error);
        if (result.added) saved++;
        else messages.push(file.name + ' was already imported.');
      } catch (failure) {
        messages.push(file.name + ' · ' + (failure.message || 'Could not import this email.'));
      }
    }
    await load();
    onChange();
    if (saved) messages.unshift(saved === 1 ? 'Refund email imported.' : saved + ' refund emails imported.');
    feedback.textContent = messages.join(' ');
    uploadButton.disabled = false;
  });

  return {
    render, load, open,
    attention: () => linked.filter(refund => refundAction(refund)).map(refund => ({
      key: 'refund:email-' + refund.id + '-' + refund.actionEvent,
      label: label(refund), meta: refundAction(refund), open: () => open(refund.id),
    })),
    tracked: purchase => byPurchase.has(purchase.id) || (purchase.returned && purchase.refundStatus === 'received'),
    forPurchase(purchase) {
      const items = byPurchase.get(purchase.id) || [];
      return items.find(active) || items[0];
    },
    returnProgress(purchase) {
      const items = byPurchase.get(purchase.id);
      if (!items || items.some(active)) return 'pending';
      const credited = items.reduce((total, refund) => total + (refund.cents ?? purchase.cents), 0);
      return credited < purchase.cents ? 'partial' : 'received';
    },
    coversLegacy: purchase => byPurchase.has(purchase.id),
    spending: purchase => purchaseSpending(purchase, (byPurchase.get(purchase.id) || [])
      .reduce((sum, refund) => sum + (refund.cents ?? purchase.cents), 0)),
  };
}
