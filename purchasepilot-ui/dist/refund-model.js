import { today } from './model.js';

export const refundStatuses = {
  requested: 'Awaiting confirmation',
  pending: 'In progress',
  received: 'Received',
  closed: 'Declined',
};

const statusOrder = { requested: 0, pending: 1, closed: 2, received: 3 };

export function summarizeRefund({ id, events, overrides }) {
  const chronological = [...events].sort((a, b) => (a.sentAt || '').localeCompare(b.sentAt || '') ||
    statusOrder[a.status] - statusOrder[b.status]);
  const latest = chronological.at(-1);
  const newest = [...chronological].reverse();
  const update = newest.find(event => event.status !== 'requested') || latest;
  const received = chronological.find(event => event.status === 'received');
  const initiated = chronological.find(event => event.status === 'pending');
  const value = field => newest.find(event => event[field] != null && event[field] !== '')?.[field];
  const status = overrides.receivedOn || received ? 'received' : update.status;
  return {
    id, status, topic: latest.topic, merchant: overrides.merchant ?? value('merchant'), item: overrides.item ?? value('item'),
    category: value('category'), purchaseDate: value('purchaseDate'), purchaseCents: value('purchaseCents'),
    cents: overrides.cents ?? value('refundCents'), purchaseOverride: overrides.purchaseId,
    requestedOn: overrides.requestedOn ?? chronological.find(event => event.status === 'requested')?.date,
    initiatedOn: overrides.initiatedOn ?? initiated?.date, receivedOn: overrides.receivedOn || received?.receivedDate || received?.date,
    manuallyReceived: Boolean(overrides.receivedOn),
    expectedFrom: overrides.expectedFrom ?? value('expectedFrom'), expectedBy: overrides.expectedBy ?? value('expectedBy'),
    action: status === 'pending' || status === 'requested' ? (latest.action || update.action) : undefined,
    followUp: value('followUp'), detail: value('detail'),
    lastUpdated: latest.date,
    actionEvent: (latest.action ? latest : update).id,
  };
}

const normalize = value => (value || '').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function matchScore(refund, purchase) {
  const item = normalize(purchase.item);
  const merchant = normalize(refund.merchant);
  const itemMatch = Boolean(item && (item === normalize(refund.item) ||
    (item.length >= 5 && (' ' + normalize(refund.topic) + ' ').includes(' ' + item + ' '))));
  const merchantMatch = Boolean(merchant && merchant === normalize(purchase.store));
  const dateMatch = refund.purchaseDate === purchase.date;
  const amountMatch = (refund.purchaseCents ?? refund.cents) === purchase.cents;
  const categoryMatch = refund.category === purchase.category;
  if ((refund.purchaseDate && !dateMatch) || (refund.category && !categoryMatch) ||
    (refund.purchaseCents && !amountMatch)) return 0;
  if (!(itemMatch && (amountMatch || dateMatch)) && !(merchantMatch && amountMatch && dateMatch)) return 0;
  return Number(itemMatch) * 4 + Number(merchantMatch) * 3 + Number(amountMatch) * 3 +
    Number(dateMatch) * 3 + Number(categoryMatch);
}

export function linkRefunds(refunds, purchases) {
  const byId = new Map(purchases.map(purchase => [purchase.id, purchase]));
  const claimed = new Set(refunds.map(refund => refund.purchaseOverride).filter(Boolean));
  const candidates = new Map();
  const counts = new Map();
  for (const refund of refunds) {
    if (refund.purchaseOverride !== undefined || refund.status === 'closed') continue;
    const scores = purchases.filter(purchase => !claimed.has(purchase.id))
      .map(purchase => ({ purchase, score: matchScore(refund, purchase) }))
      .filter(({ score }) => score > 0).sort((a, b) => b.score - a.score);
    if (!scores.length || scores[0].score === scores[1]?.score) continue;
    const { purchase } = scores[0];
    candidates.set(refund.id, purchase);
    counts.set(purchase.id, (counts.get(purchase.id) || 0) + 1);
  }
  return refunds.map(refund => {
    const match = candidates.get(refund.id);
    const auto = Boolean(match && counts.get(match.id) === 1);
    const purchase = auto ? match : byId.get(refund.purchaseOverride);
    return { ...refund, purchase, auto };
  });
}

export function refundAction(refund, day = today()) {
  if (refund.status !== 'pending' && refund.status !== 'requested') return '';
  return refund.action || (refund.followUp && refund.expectedBy && day > refund.expectedBy ? refund.followUp : '');
}

export function purchaseSpending(purchase, refundCredit = 0) {
  return purchase.refundStatus === 'received' ? 0 : Math.max(0, purchase.cents - refundCredit);
}
