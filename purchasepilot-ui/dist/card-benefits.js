import { fetchAccountData, requireSensitiveAccess } from './account-session.js';
import { dateLabel, today } from './model.js';
import { activeCardOffers, CARD_BENEFITS_REVIEWED, CARD_ISSUERS, cardIssuer, cardProduct } from './card-benefits-data.js';

export function setupCardBenefits(make) {
  const get = id => document.getElementById(id);
  const add = get('card-add');
  const view = get('card-view');
  const status = get('card-benefits-status');
  const content = get('card-benefits-content');
  const list = get('saved-cards-list');
  const detail = get('card-benefits-detail');
  const editor = get('card-add-dialog');
  const form = get('card-add-form');
  const { issuer, issuerName, product } = form.elements;
  const productName = form.elements.namedItem('name');
  const addError = get('card-add-error');
  const save = get('card-save');
  const cancelAdd = get('card-add-cancel');
  const remover = get('card-remove-dialog');
  const removeError = get('card-remove-error');
  const confirmRemove = get('card-remove-confirm');
  const cancelRemove = get('card-remove-cancel');
  let cards = [];
  let selectedId;
  let loading = false;
  let busy = false;
  let visible = false;
  let action = 'unlock';
  let expiresAt = 0;
  let relockTimer;

  issuer.append(...Object.entries(CARD_ISSUERS).map(([id, entry]) => new Option(entry.name, id)), new Option('Other issuer', 'other'));

  function link(text, href) {
    const anchor = make('a', 'link-button', text);
    anchor.href = href;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    return anchor;
  }

  function renderDetail(card) {
    detail.replaceChildren();
    if (!card) return;
    const source = cardIssuer(card.issuer);
    const terms = cardProduct(card.issuer, card.product);
    const title = make('div');
    const cardLabel = card.last4 ? card.issuerName + ' · •••• ' + card.last4 : card.issuerName;
    title.append(make('p', 'card-benefits-copy', cardLabel), make('h3', '', card.name));
    const remove = make('button', 'button danger', 'Remove');
    remove.type = 'button';
    remove.setAttribute('aria-label', 'Remove ' + card.name);
    remove.addEventListener('click', () => {
      removeError.hidden = true;
      get('card-remove-description').textContent = card.name + ' will be removed from your saved cards.';
      remover.showModal();
    });
    const heading = make('div', 'card-detail-heading');
    heading.append(title, remove);
    detail.append(heading);

    const sections = make('div', 'card-benefits-sections');
    const rewards = make('section', 'card-benefits-block');
    rewards.append(make('h4', '', 'Cash back & rewards'));
    if (terms) {
      const rates = make('dl', 'card-reward-rates');
      for (const [rate, description] of terms.rates) {
        const row = make('div');
        row.append(make('dt', '', rate), make('dd', '', description));
        rates.append(row);
      }
      rewards.append(rates);
      if (terms.redemption) rewards.append(make('p', 'card-benefits-copy', terms.redemption));
      rewards.append(link('View issuer rewards and benefits', terms.source));
    } else {
      rewards.append(make('p', 'card-benefits-copy', 'A verified rewards summary is unavailable for this product. Check the benefits guide or rewards page for your exact card.'));
      if (source) rewards.append(link('Browse issuer credit cards', source.website));
    }
    sections.append(rewards);

    const deals = make('section', 'card-benefits-block');
    deals.append(make('h4', '', 'Deals & credits'));
    const activeOffers = activeCardOffers(terms, today());
    if (activeOffers.length) {
      const offers = make('ul', 'card-benefits-list');
      for (const offer of activeOffers) {
        const item = make('li', '', offer.text + ' Ends ' + dateLabel(offer.through, true) + '. ');
        item.append(link('Offer terms', offer.source || terms.source));
        offers.append(item);
      }
      deals.append(offers);
    }
    if (terms?.benefits?.length) {
      const benefits = make('ul', 'card-benefits-list');
      for (const benefit of terms.benefits) benefits.append(make('li', '', benefit));
      deals.append(benefits);
    }
    if (source) {
      const [name, directions, url] = source.offers;
      deals.append(make('p', 'card-benefits-copy', directions), link(name, url));
    } else {
      deals.append(make('p', 'card-benefits-copy', 'Check the Offers or Rewards section in your issuer’s official app for current deals and activation requirements.'));
    }
    sections.append(deals);
    detail.append(sections);
    if (terms) detail.append(make('p', 'card-benefits-copy card-terms-date',
      'Published U.S. card terms checked ' + CARD_BENEFITS_REVIEWED + '. Your account agreement and offer terms determine eligibility.'));
  }

  function selectCard(id) {
    selectedId = id;
    for (const choice of list.querySelectorAll('button')) {
      choice.setAttribute('aria-pressed', String(choice.dataset.cardId === id));
    }
    renderDetail(cards.find(card => card.id === id));
  }

  function render() {
    list.replaceChildren();
    for (const card of cards) {
      const choice = make('button', 'saved-card-choice');
      choice.type = 'button';
      choice.dataset.cardId = card.id;
      choice.append(make('span', '', card.last4 ? card.issuerName + ' · •••• ' + card.last4 : card.issuerName),
        make('strong', '', card.name));
      choice.addEventListener('click', () => {
        if (expiresAt > Date.now()) selectCard(card.id);
        else lockView('unlock', 'Your one-hour viewing window expired.');
      });
      list.append(choice);
    }
    status.textContent = cards.length ? '' : 'Add a card by issuer and product to see what it earns and where to find offers.';
    content.hidden = !cards.length;
    view.hidden = true;
    selectCard(cards.find(card => card.id === selectedId)?.id ?? cards[0]?.id);
  }

  function lockView(mode, message, notice = '') {
    const focusView = visible && (content.contains(document.activeElement) || remover.open);
    if (remover.open) remover.close();
    get('card-remove-description').textContent = '';
    clearTimeout(relockTimer);
    expiresAt = 0;
    cards = [];
    selectedId = undefined;
    list.replaceChildren();
    detail.replaceChildren();
    content.hidden = true;
    action = mode;
    status.textContent = [notice, message].filter(Boolean).join(' ');
    view.textContent = { unlock: 'View saved cards', setup: 'Set up authenticator', retry: 'Try again' }[mode];
    view.hidden = !visible;
    if (focusView) view.focus();
  }

  function checkExpiry() {
    if (expiresAt && expiresAt <= Date.now()) lockView('unlock', 'Your one-hour viewing window expired.');
  }

  async function refresh({ notice = '', preferredId } = {}) {
    if (!visible || loading || busy) return;
    loading = true;
    try {
      const response = await fetchAccountData('/api/cards');
      if (response.status === 403) {
        const { setupRequired } = await response.json();
        lockView(setupRequired ? 'setup' : 'unlock', setupRequired
          ? 'Set up an authenticator to view saved cards.' : 'Verify with your authenticator to view saved cards for one hour.', notice);
        return;
      }
      if (!response.ok) throw new Error();
      const saved = await response.json();
      if (!visible) return;
      const expiry = Number(response.headers.get('X-Card-Access-Expires'));
      if (!Number.isFinite(expiry) || expiry <= Date.now()) {
        lockView('unlock', 'Your viewing window expired. Verify again to view saved cards.', notice);
        return;
      }
      cards = saved;
      selectedId = preferredId ?? selectedId;
      expiresAt = expiry;
      clearTimeout(relockTimer);
      relockTimer = setTimeout(checkExpiry, expiry - Date.now() + 1);
      render();
      if (notice) status.textContent = notice;
    } catch {
      lockView('retry', 'Could not load your saved cards.', notice);
    } finally {
      loading = false;
    }
  }

  function updateProductField() {
    const manual = issuer.value === 'other' || product.value === 'other';
    get('card-product-name-label').hidden = productName.disabled = !manual;
    productName.required = manual;
  }

  function updateIssuerField() {
    const custom = issuer.value === 'other';
    get('card-issuer-name-label').hidden = issuerName.disabled = !custom;
    issuerName.required = custom;
    get('card-product-label').hidden = custom;
    product.disabled = custom || !issuer.value;
    const available = Object.entries(cardIssuer(issuer.value)?.products || {});
    product.replaceChildren(new Option('Choose a card', ''),
      ...available.map(([id, entry]) => new Option(entry.name, id)),
      new Option('My card isn’t listed', 'other'));
    productName.value = '';
    updateProductField();
  }

  add.addEventListener('click', () => {
    form.reset();
    updateIssuerField();
    addError.hidden = true;
    editor.showModal();
  });
  issuer.addEventListener('change', updateIssuerField);
  product.addEventListener('change', updateProductField);
  view.addEventListener('click', async () => {
    if (action === 'setup') {
      get('mfa-open').click();
      return;
    }
    view.disabled = true;
    try {
      if (action === 'retry' || await requireSensitiveAccess('cards')) await refresh();
    } finally {
      view.disabled = false;
      if (!view.hidden) view.focus();
      else (list.querySelector('[aria-pressed="true"]') || add).focus();
    }
  });
  get('mfa-dialog').addEventListener('close', () => { if (visible) void refresh(); });
  window.addEventListener('focus', checkExpiry);
  document.addEventListener('visibilitychange', checkExpiry);
  add.disabled = false;
  cancelAdd.addEventListener('click', () => editor.close());
  cancelRemove.addEventListener('click', () => remover.close());
  editor.addEventListener('close', () => form.reset());
  remover.addEventListener('close', () => { get('card-remove-description').textContent = ''; });
  for (const dialog of [editor, remover]) dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || loading) return;
    const input = Object.fromEntries(new FormData(form));
    if (input.product === 'other') delete input.product;
    addError.hidden = true;
    busy = save.disabled = cancelAdd.disabled = true;
    let savedCard = false;
    let savedId;
    const fields = [...form.querySelectorAll('input:enabled, select:enabled')];
    for (const field of fields) field.disabled = true;
    try {
      const response = await fetchAccountData('/api/cards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      if (response.status !== 204) {
        const saved = await response.json();
        if (!response.ok) throw new Error(saved.error);
        savedId = saved.id;
      }
      savedCard = true;
      editor.close();
    } catch (error) {
      addError.textContent = error.message || 'Could not save the card.';
      addError.hidden = false;
    } finally {
      busy = save.disabled = cancelAdd.disabled = false;
      for (const field of fields) field.disabled = false;
    }
    if (savedCard) {
      await refresh({ notice: 'Card saved.', preferredId: savedId });
      if (visible) (list.querySelector('[aria-pressed="true"]') || view).focus();
    }
  });

  confirmRemove.addEventListener('click', async () => {
    checkExpiry();
    if (busy || loading || !selectedId) return;
    const id = selectedId;
    removeError.hidden = true;
    busy = confirmRemove.disabled = cancelRemove.disabled = true;
    try {
      const response = await fetchAccountData('/api/cards/' + id, { method: 'DELETE' });
      if (response.status === 403) {
        lockView('unlock', 'Verify with your authenticator to manage saved cards.');
        return;
      }
      if (!response.ok && response.status !== 404) throw new Error();
      if (expiresAt <= Date.now()) return;
      cards = cards.filter(card => card.id !== id);
      remover.close();
      render();
      (list.querySelector('[aria-pressed="true"]') || add).focus();
    } catch {
      removeError.textContent = 'Could not remove the card. Try again.';
      removeError.hidden = false;
    } finally {
      busy = confirmRemove.disabled = cancelRemove.disabled = false;
    }
  });

  return {
    setVisible(show) {
      visible = show;
      if (show) void refresh();
      else lockView('unlock', 'Saved cards are locked.');
    },
  };
}
