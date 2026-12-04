import { CATEGORIES, centsFromInput, today } from './dist/model.js';
import { leadingDate } from './dist/receipt-date.js';
import { suggestCategory } from './dist/receipt-ocr.js';

const amountLabel = /^(?:(?:payment|transaction|transfer|sent|purchase)\s+amount|amount(?:\s+(?:paid|sent|charged))?|(?:grand |order |payment )?total(?:\s+(?:paid|charged))?)(?=\s*[:|=]|\s*$|\s+(?:US\$|USD\b|\$|\d))/i;
const merchantLabel = /^(?:merchant(?: name)?|seller|sold by)(?=\s*[:|=]|\s*$)/i;
const recipientLabel = /^(?:recipient(?: name)?|sent to|paid to|payment to|to)(?=\s*[:|=]|\s*$)/i;
const noteLabel = /^(?:payment (?:note|memo|description)|note|memo|description|item(?: name)?|message|for)(?=\s*[:|=]|\s*$)/i;
const dateLabel = /^(?:(?:transaction|payment|transfer|purchase|sent) (?:date(?:\/time)?|on)|date(?:\/time| sent)?|date of (?:payment|transaction)|completed on)(?=\s*[:|=]|\s*$|\s+\d|\s+[A-Za-z]+[ ,])/i;
const categoryLabel = /^(?:(?:purchase|transaction|merchant) )?category(?=\s*[:|=]|\s*$)/i;
const statusLabel = /^(?:(?:payment|transaction|transfer) )?status(?=\s*[:|=]|\s*$)/i;
const excludedStatus = /^(?:pending|processing|scheduled|requested|declined|failed|cancell?ed|reversed|refunded|expired|returned|unclaimed|on hold|in progress)\b/i;
const nonPurchase = /^(?:you (?:have )?received\b|.{1,80} (?:sent|paid) you\b|.{1,80} requested\b|(?:incoming|received|requested|scheduled|upcoming|failed|cancell?ed|declined|pending|refunded) (?:payment|transfer)\b|(?:your )?(?:payment|transfer|money) (?:was |is |has been )?(?:received\b|sent to you\b|scheduled\b|pending\b|requested\b|cancell?ed\b|failed\b|declined\b|reversed\b|refunded\b|request\b|reminder\b)|(?:your )?(?:refund|cash out|bank transfer|balance transfer|deposit|money request|request for money|add money|add cash|withdrawal|cash-out)\b|you (?:requested|added|withdrew|cashed out)\b)/i;
const selfTransfer = /\b(?:to your (?:own )?(?:(?:linked )?bank(?: account)?|(?:cash app|venmo|paypal) balance|(?:checking|savings|external) account)|between your accounts)\b/i;

const currency = /(?:USD\s*\$?\s*|US\$\s*|\$\s*)/.source;
const digits = /(?:\d{1,3}(?:,\d{3})+|\d+)(?:\s*\.\s*\d\s*\d)?(?![\d,]|\.\d)/.source;
const explicitMoney = currency + digits + '(?:[ \t]+USD\\b)?';
const money = new RegExp('^(?:' + currency + ')?(' + digits + ')(?:\\s+USD)?[.!]?$', 'i');
const amountFirst = new RegExp('^(?:you (?:have )?(?:sent|paid|spent|made a payment of) (?:a payment of )?|(?:a )?(?:payment|transfer) of )(' + explicitMoney +
  ')(?: (?:was |has been )?sent)?(?: (?:to|at) (.+))?$', 'i');
const recipientFirst = new RegExp('^(?:you (?:have )?(?:paid|sent(?: money)?)(?: to)?|(?:your )?(?:payment|transfer) (?:sent )?to|sent to|paid to) (.+?)(?: (?:a payment of )?(' +
  explicitMoney + ')(.*))?$', 'i');
const footer = /^(?:for any issues|if you (?:don['’]t|did not|do not)|for security reasons|manage (?:your )?notifications|unsubscribe|this (?:payment|transaction) will be reviewed|©)/i;

function serviceFor(sender, subject, sources) {
  const domain = sender?.address?.split('@').at(-1)?.toLowerCase() || '';
  const related = root => domain === root || domain.endsWith('.' + root);
  const heading = [subject, ...sources.map(text => text.slice(0, 800))].join('\n');
  if (related('venmo.com')) return 'Venmo';
  if (related('cash.app') || related('cashapp.com') || (related('square.com') && /\bcash app\b/i.test(heading))) return 'Cash App';
  if (related('zellepay.com') || (domain && /\bzelle\b/i.test(heading) &&
      /\b(?:zelle[®™]?\s+(?:payment|transfer|activity)|(?:payment|transfer|sent|money) .{0,55}\bzelle)\b/i.test(heading))) return 'Zelle';
  if (related('paypal.com')) return 'PayPal';
}

function parseAmount(value) {
  const match = money.exec(value.trim());
  if (!match) return;
  const cents = centsFromInput(match[1].replace(/[\s,]/g, ''));
  if (cents > 0 && cents <= 999999999) return (cents / 100).toFixed(2);
}

function valueAfter(lines, index, pattern) {
  const line = lines[index];
  const label = pattern.exec(line);
  if (label) return line.slice(label[0].length).replace(/^[\s:|=]+/, '') || lines[index + 1];
}

function amountAt(value, lines, nextIndex, requireCurrency = false) {
  if (!value || (requireCurrency && !/^(?:USD\b|US\$|\$)/i.test(value))) return;
  let joined = value;
  let length = 1;
  for (const piece of lines.slice(nextIndex, nextIndex + 4)) {
    if (!/^(?:[.,]|\d{1,3}|USD)$/i.test(piece)) break;
    joined += /^\d+$/.test(piece) && /[.,]\s*\d?$/.test(joined) ? piece : ' ' + piece;
    length++;
  }
  const amount = parseAmount(joined);
  if (amount) return { amount, length, evidence: joined };
  const single = parseAmount(value);
  if (single && !/^\./.test(lines[nextIndex] || '')) return { amount: single, length: 1, evidence: value };
}

function payeeName(value, service) {
  const name = value?.replace(/\s+(?:on\s+(?=\d|[A-Za-z]+\s+\d)|(?:through|using|with|via) (?:Venmo|Cash App|PayPal|Zelle)\b).*$/i, '')
    .replace(/\s+\([^()]*@[^()]+\)$/, '').replace(/[.,!]+$/, '').trim();
  if (name && name.length <= 80 && /\p{L}/u.test(name) && !/@[^ ]+\.[a-z]{2,}|https?:|^\d|^(?:you|yourself|your\b|money\b|payment\b|recipient\b)|\$\s*\d|^(?:venmo|cash app|paypal|zelle)$/i.test(name) &&
      name.toLowerCase() !== service.toLowerCase()) return name;
}

function unique(values) {
  return values.size === 1 ? values.values().next().value : undefined;
}

function transactionLine(value) {
  return value.normalize('NFKC').replace(/^(?:[ \t]*>[ \t]?)+/, '').trim().replace(/^you['’]ve\b/i, 'You have');
}

export function paymentEmailFields(sender, subject, ...sources) {
  const topic = transactionLine(subject.replace(/^(?:\s*(?:re|fwd?)\s*:)+\s*/i, ''));
  const service = serviceFor(sender, topic, sources);
  if (!service) return;
  const bodies = sources.map(source => {
    const lines = source.split(/\r?\n/).map(transactionLine).filter(Boolean);
    const stop = lines.findIndex(line => footer.test(line));
    return lines.slice(0, stop < 0 ? 140 : stop);
  });
  if ([topic, ...bodies.flatMap(lines => lines.slice(0, 6))].some(line => nonPurchase.test(line) || selfTransfer.test(line))) return {};
  if (bodies.some(lines => lines.some((_, index) => excludedStatus.test(valueAfter(lines, index, statusLabel) || '')))) return {};

  const amounts = new Map();
  const supplementalTotals = new Map();
  const merchants = new Set();
  const recipients = new Set();
  const headlineRecipients = new Set();
  const dates = new Set();
  const notes = new Set();
  const categories = new Set();
  let sent = false;
  const addDate = value => {
    const date = value && leadingDate(value);
    if (date) dates.add(date);
  };
  const addParty = (list, value) => {
    const name = payeeName(value, service);
    if (name && ![...list].some(entry => entry.toLowerCase() === name.toLowerCase())) list.add(name);
  };
  function addHeadline(line, rows = [], next = 0) {
    // Keep the transaction clause apart from a separate date or payment note.
    const first = amountFirst.exec(line);
    const last = first ? null : recipientFirst.exec(line);
    if (!first && !last) return;
    sent = true;
    addParty(headlineRecipients, first?.[2] || last?.[1]);
    const amount = first?.[1] || last?.[2];
    const inline = amount && parseAmount(amount);
    if (inline) amounts.set(inline, line);
    for (const match of line.matchAll(/\b(?:on|dated)\s+/gi)) addDate(line.slice(match.index + match[0].length));
    if (inline) return;
    const boxed = amountAt(rows[next], rows, next + 1, true);
    if (!boxed) return;
    amounts.set(boxed.amount, boxed.evidence);
    const note = rows[next + boxed.length];
    if (service === 'Venmo' && note && /^see (?:the )?transaction\b/i.test(rows[next + boxed.length + 1] || '')) notes.add(note);
  }

  addHeadline(topic);
  for (const lines of bodies) {
    for (const [index, line] of lines.entries()) {
      if (index < 20) addHeadline(line, lines, index + 1);
      const label = amountLabel.exec(line);
      if (label) {
        const inline = line.slice(label[0].length).replace(/^[\s:|=]+/, '');
        const parsed = amountAt(inline || lines[index + 1], lines, index + (inline ? 1 : 2));
        if (parsed) (/\btotal\b/i.test(label[0]) ? supplementalTotals : amounts).set(parsed.amount, parsed.evidence);
      }
      addParty(merchants, valueAfter(lines, index, merchantLabel));
      addParty(recipients, valueAfter(lines, index, recipientLabel));
      addDate(valueAfter(lines, index, dateLabel));
      const note = valueAfter(lines, index, noteLabel);
      if (note && note.length <= 120 && !/^https?:/i.test(note)) notes.add(note);
      const category = valueAfter(lines, index, categoryLabel);
      const known = category && CATEGORIES.find(value => value.toLowerCase() === category.toLowerCase());
      if (known) categories.add(known);
    }
  }

  if (!sent && !/^(?:your )?(?:(?:zelle[®™]?|cash app|venmo|paypal) )?(?:payment|transfer) (?:(?:was|is|has been) )?(?:sent|complete(?:d)?|successful|confirmation|receipt)\b|^receipt for your payment\b/i.test(topic)) return;
  const store = unique(merchants.size ? merchants : recipients.size ? recipients : headlineRecipients);
  const totals = amounts.size ? amounts : supplementalTotals;
  const amount = totals.size === 1 ? totals.keys().next().value : undefined;
  const note = unique(notes);
  const date = unique(dates);
  return {
    store, amount, evidence: totals.get(amount), date: date && date <= today() ? date : undefined, hasDate: dates.size > 0,
    item: note || (store ? service + ' payment to ' + store : undefined),
    category: unique(categories) || CATEGORIES.find(value => value.toLowerCase() === note?.toLowerCase()) ||
      suggestCategory(store, note || '') || 'Other',
    payment: service,
  };
}
