import { createHash } from 'node:crypto';
import { emailHtmlText, parseEmail } from './email.mjs';
import { CATEGORIES, centsFromInput, localDate } from './dist/model.js';
import { explicitPurchaseDate, leadingDate } from './dist/receipt-date.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const clean = value => value.replace(/\s+/g, ' ').trim();
const usd = /(?:US\$|\$|USD\s+)(\d{1,3}(?:,\d{3})+|\d+)(\.\d{2})?(?!\d|[.,]\d)/.source;

function amountFrom(text, label) {
  const amounts = new Set();
  for (const pattern of [
    '\\b' + label + '\\s*(?:(?:amount|total|price|of|was|is)\\s*)?[:=-]?\\s*' + usd,
    usd + '\\s+(?:(?:has been|was|will be)\\s+|(?:as|for)\\s+(?:a |your |the )?)' + label + '\\b',
  ]) {
    for (const [, dollars, fraction] of text.matchAll(new RegExp(pattern, 'gi'))) {
      const cents = centsFromInput(dollars.replaceAll(',', '') + (fraction || ''));
      if (cents > 0 && cents <= 999999999) amounts.add(cents);
    }
  }
  return amounts.size === 1 ? [...amounts][0] : undefined;
}

function addDays(date, days, weekdays) {
  const result = new Date(date + 'T12:00:00Z');
  while (days > 0) {
    result.setUTCDate(result.getUTCDate() + 1);
    if (!weekdays || (result.getUTCDay() !== 0 && result.getUTCDay() !== 6)) days--;
  }
  return result.toISOString().slice(0, 10);
}

export function refundEvent(mail, bytes) {
  const subject = clean(mail.subject || '').slice(0, 240);
  const topic = subject.replace(/\s*-\s*\[automated reply:.*$/i, '')
    .replace(/^(?:(?:re|fwd?)\s*:\s*|\[[^\]]+\]\s*)+/i, '');
  const source = mail.text?.trim() || emailHtmlText(mail);
  const body = source.slice(0, 32_000).split(/\r?\n/)
    .filter(line => !/^\s*>/.test(line))
    .join('\n').split(/^\s*(?:On .+wrote:|-+\s*(?:Original|Forwarded) Message\s*-+)\s*$/im)[0];
  const content = clean(body);
  const received = new RegExp('\\b(?:refund (?:of\\s+' + usd +
    '\\s+)?(?:(?:has|had) (?:now )?been |was |is (?:now )?)?(?:credited|deposited|posted|received|complete(?:d)?)|(?:received|credited|deposited|posted) (?:your |the )?refund(?!\\s+(?:request|inquiry|application)))\\b', 'i');
  const pending = /\b(?:get started on (?:a|your|the) refund|refund (?:has been |was |is )?(?:approved|initiated|issued|processed|sent|on its way|pending|in progress)|(?:processing|approved|initiated|issued|processed|sent) (?:a |your |the )refund|(?:will|we’ll|we'll) refund|(?:should|will) (?:see|receive) (?:this|your|the) refund)\b/i;
  const denied = /\b(?:refund (?:request )?(?:has been |was |is )?(?:denied|declined|rejected)|(?:unable to|cannot|can’t|can't) (?:issue (?:a|your|the) refund|refund))\b/i;
  const request = /\b(?:your refund request|received (?:a|your|the) (?:request for a refund|refund request)|(?:i|we) (?:want to|would like to|need to) request a refund|refund (?:status|confirmation))\b/i;
  const subjectContext = /\brefund(?:s|ed|ing)?\b/i.test(topic);
  const positive = (content + '. ' + topic).replace(/\b(?:if|unless|whether|once|when)\b[^.!?]*/gi, '')
    .replace(/\b(?:not|never|haven['’]t|wasn['’]t|didn['’]t)\b[^.!?]*/gi, '');
  const status = denied.test(content) ? 'closed' :
    received.test(positive) ? 'received' : pending.test(positive) ? 'pending' : 'requested';
  if (status === 'requested' && !subjectContext && !request.test(content)) return;
  if (status === 'requested' && /\b(?:return(?:s)? and refund(?:s)? policy|refund policy)\b/i.test(topic) && !request.test(topic)) return;
  if (status === 'requested' && !subjectContext && /\b(?:return|refund) policy\b/i.test(content)) return;

  const domain = mail.from?.address?.split('@').at(-1)?.toLowerCase() || '';
  const sender = mail.from?.name?.replace(/\s+(?:bot\s*)?\((?:customer )?support\)$|\s+(?:customer )?(?:support|team)$/i, '').trim();
  const merchant = (/^(?:support|customer (?:service|support)|billing|no[- ]?reply)$/i.test(sender || '') ? '' : sender) ||
    (/^(?:gmail|outlook|yahoo|icloud|hotmail)\./.test(domain) ? '' : domain.split('.').slice(-2, -1)[0]);
  const item = body.match(/^\s*(?:item(?: name)?|product(?: name)?|purchase description|subscription|plan)\s*:\s*(\S[^\r\n]{0,119})/im)?.[1].trim();
  const category = body.match(/^\s*category\s*:\s*([^\r\n]+)/im)?.[1].trim();
  const timestamp = new Date(mail.date || '');
  const date = Number.isFinite(timestamp.getTime()) ? localDate(timestamp) : undefined;
  const estimate = status === 'pending' && content.match(/\brefund\b[^.!?]{0,110}?\b(\d{1,2})(?:\s*(?:[-–—]|to)\s*(\d{1,2}))?\s+(business\s+|calendar\s+)?days?\b/i);
  const expected = status === 'pending' && content.match(/\b(?:expected(?: refund)? (?:date|by)|refund (?:will arrive|expected) by)\s*:?\s*(.+)/i);
  const explicit = expected && leadingDate(expected[1]);
  const min = estimate && Number(estimate[1]);
  const max = estimate && Number(estimate[2] || estimate[1]);
  const range = date && min > 0 && max >= min;
  const business = /business/i.test(estimate?.[3] || '');
  const followUp = content.match(/\bif you (?:do not|don['’]t|haven['’]t(?: yet)?) (?:see|receive|received) (?:your |the |this )?refund\b[^.!?]{0,220}\bcontact\b[^.!?]{0,140}/i)?.[0];
  const actionText = body.replace(/\n(?!\s*\n)/g, ' ').split(/\n+/).map(clean).filter(Boolean).join('. ');
  const actions = [...actionText.matchAll(/(?:^|(?<=[.!?])\s+)((?:to (?:complete|process|receive|request|get) (?:your|the|a) refund,?\s+(?:please\s+)?|(?:please|you (?:need to|must)|we need you to)\s+)(?:reply|respond|provide|submit|send|upload|return|contact|confirm|complete|fill out|verify)\b(?:[^.!?]|\.(?=\d)){0,260})/gi)];
  const action = status !== 'received' && status !== 'closed' && actions.map(match => match[1])
    .find(text => !/\b(?:if you (?:still )?(?:need help|have (?:any )?questions)|above this line)\b/i.test(text));
  const refundCents = amountFrom(content, 'refund(?:ed)?');
  const purchaseCents = amountFrom(content, '(?:purchase|order|transaction|charg(?:e|ed))');
  const purchaseDate = explicitPurchaseDate(body);
  const normalizedTopic = topic.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const refs = mail.headers.filter(({ key }) => key === 'references' || key === 'in-reply-to')
    .flatMap(({ value }) => value.match(/<[^<>\s]{1,254}>/g) || []);
  const ticket = body.match(/\b(?:ticket|request|case)\s*(?:#|number(?:\s*:)?\s*|id\s*:\s*)([a-z\d-]{3,40})\b/i)?.[1] ||
    body.match(/\[([A-Z\d]{4,}-[A-Z\d]{4,})\]\s*$/m)?.[1];
  const messageId = mail.messageId?.match(/<[^<>\s]{1,254}>/)?.[0];
  const keys = [
    ...[messageId, ...refs].filter(Boolean).map(value => 'message:' + value.toLowerCase()),
    ...(domain && ticket ? ['ticket:' + domain + ':' + ticket.toLowerCase()] : []),
    ...(domain && normalizedTopic && purchaseDate && purchaseCents ?
      ['purchase:' + [domain, normalizedTopic, purchaseDate, purchaseCents].join(':')] : []),
  ].map(hash);
  const freePlan = /\b(?:returned?|revert(?:ed)?|downgrad(?:e|ed)) to (?:the |a )?free (?:version|plan)\b/i.test(content);
  const originalCard = /\b(?:same|original) (?:credit |debit )?card\b/i.test(content);
  return {
    id: hash(messageId?.toLowerCase() || bytes), keys: [...new Set(keys)],
    sentAt: date && timestamp.toISOString(), date, merchant: merchant?.slice(0, 80),
    topic: (topic || 'Refund request').slice(0, 120), item, status,
    category: CATEGORIES.find(value => value.toLowerCase() === category?.toLowerCase()),
    purchaseDate, purchaseCents, refundCents,
    receivedDate: status === 'received' ? leadingDate(content.match(/\b(?:credited|posted|received|deposited|completed) on\s+(.+)/i)?.[1] || '') : undefined,
    expectedFrom: explicit || (range ? addDays(date, min, business) : undefined),
    expectedBy: explicit || (range ? addDays(date, max, business) : undefined),
    action: action || undefined, followUp,
    detail: [originalCard && 'The refund is expected on the original card.', freePlan && 'The account will return to the free plan.'].filter(Boolean).join(' '),
  };
}

export async function readRefundEmail(bytes) {
  return refundEvent(await parseEmail(bytes), bytes);
}
