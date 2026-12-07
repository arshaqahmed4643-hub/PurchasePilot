import { centsFromInput } from './dist/model.js';
import { explicitPurchaseDate, explicitPurchaseDateDetails, leadingDate } from './dist/receipt-date.js';
import { suggestCategory } from './dist/receipt-ocr.js';

const issuers = [
  [/^(?:discover|discovercard)\.com$/i, /^(?:discover(?: card| bank| financial services| alerts?| notifications?)?)$/i],
  [/^capitalone\.com$/i, /^(?:capital one(?: bank| alerts?| notifications?)?|eno)$/i],
  [/^(?:washtrust|watrust|washingtontrust)\.com$/i, /^(?:the )?washington trust(?: bank| company| alerts?)?$/i],
  [/^chase\.com$/i, /^chase(?: bank| alerts?)?$/i],
  [/^(?:americanexpress|aexp)\.com$/i, /^(?:american express|amex)(?: alerts?)?$/i],
  [/^wellsfargo\.com$/i, /^wells fargo(?: bank| alerts?)?$/i],
  [/^citi(?:bank)?\.com$/i, /^citi(?:bank)?(?: alerts?)?$/i],
  [/^bankofamerica\.com$/i, /^bank of america(?: alerts?)?$/i],
  [/^usbank\.com$/i, /^u\.?s\.? bank(?: alerts?)?$/i],
  [/^pnc\.com$/i, /^pnc(?: bank)?(?: alerts?)?$/i],
  [/^(?:td|tdbank)\.com$/i, /^td(?: bank)?(?: alerts?)?$/i],
  [/^navyfederal\.org$/i, /^navy federal(?: credit union)?(?: alerts?)?$/i],
];

const purchaseTopic = /\b(?:purchase|charge|transaction) (?:alert|notif(?:ication)?|confirmation|details)\b|\b(?:purchase|charge|transaction) (?:(?:of|for|in the amount of) .{1,30} )?(?:(?:was|has been) )?(?:made|approved|authorized|posted)\b|\bcard (?:was |has been )?used\b|\b(?:made|make|approved) a (?:.{1,20} )?(?:purchase|charge|transaction)\b/i;
const cardContext = /\b(?:(?:credit|debit) card|card (?:ending|used|activity|purchase|transaction)|cardmember)\b/i;
const nonPurchaseTopic = /\b(?:declin(?:e|ed)|refund(?:ed)?|reversal|reversed|voided|cash advance|withdrawal|deposit|transfer|statement ready|balance (?:alert|update)|payment (?:due|reminder|received|posted|confirmation)|(?:unauthorized|suspicious) (?:purchase|charge|activity))\b/i;
const nonPurchaseDetail = /^(?:(?:transaction|activity) type\s*[:=]?\s*(?:refund|credit|reversal|withdrawal|deposit|transfer|payment|cash advance)\b|(?:(?:transaction )?status\s*[:=]?\s*)?(?:(?:your |the )?(?:purchase|charge|transaction) (?:was |has been )?)?(?:declined|reversed|voided|canceled|cancelled)\b)/im;
const merchantLabel = /^(?:merchant(?: name| description)?|(?:transaction|purchase) merchant|business name|store(?: name)?|(?:purchase|transaction) at)(?=\s*[:=|]|\s*$)/i;
const categoryLabel = /^(?:(?:merchant|transaction|purchase|spending) )?category(?=\s*[:=|]|\s*$)/i;
const amountLabel = /^(?:(?:transaction|purchase|charge|authorization|authorized|amount of (?:purchase|transaction))(?: amount)?|amount(?: charged)?)(?:[ \t]*\(USD\))?(?=[ \t]*[:=|$]|\s*$|[ \t]+(?:USD\b|US\$|\d))/i;
const dateLabel = /^(?:(?:transaction|purchase) )?date(?:\s*(?:\/|&|and)\s*time)?(?=\s*[:=|]|\s*$)|^date of (?:the )?transaction\b/i;
const dollars = /(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?/.source;
const currency = /(?:USD[ \t]*\$?|US\$|\$)[ \t]*/.source;
const labeledAmount = new RegExp('^(?:' + currency + ')?(' + dollars + ')(?:[ \t]+USD)?[.!]?$', 'i');
const moneyToken = /(?<![\w$])/.source + '(' + currency + dollars + ')' + /(?![\d,]|\.\d)/.source;
const proseAmount = new RegExp([
  /\b(?:purchase|charge|transaction)(?: (?:was|has been) (?:made|approved|authorized|posted))? (?:in the amount of |for |of )/.source + moneyToken,
  /\b(?:purchase|charge|transaction)\b[^.!?]{0,160}?\b(?:for|in the amount of) /.source + moneyToken,
  moneyToken + / (?=(?:purchase|charge|transaction|at)\b)/.source,
].join('|'), 'gi');
const proseMerchant = /\b(?:at|from|with) (.+?)(?= (?:for (?:USD\b|US\$|\$)|in the amount of\b|on (?=\d|[a-z]+[,.]?\s+\d|(?:mon|tues?|wed|thurs?|fri|sat|sun)[a-z]*,?\s)|at \d{1,2}:\d{2}|(?:was|is|has been) (?:made|posted|approved|authorized)|(?:on|using) (?:your|a|the) card|in [^.!?]+,\s*[A-Z]{2}\b)|[.!?](?:\s|$)|$)/gi;
const categories = [
  ['Groceries', /\b(?:grocer(?:y|ies)|supermarkets?|food stores?)\b/i],
  ['Food', /\b(?:dining|restaurants?|fast food|eating places|food (?:and|&) drink|coffee shops?|cafes?)\b/i],
  ['Electronics', /\b(?:electronics|computers?)\b/i],
  ['Clothing', /\b(?:clothing|apparel|footwear)\b/i],
  ['Home', /\b(?:home improvement|hardware|furniture|home furnishings)\b/i],
  ['Health', /\b(?:health(?:care| care)?|medical|pharmac(?:y|ies)|drug stores?)\b/i],
];

function alertLines(text) {
  return text.replace(/\u00a0/g, ' ').split(/\r?\n/)
    .map(line => line.replace(/^(?:[ \t]*>[ \t]?)+/, '').trim()).filter(Boolean);
}

function labelValue(line, next, pattern) {
  const label = pattern.exec(line);
  if (label) return line.slice(label[0].length).replace(/^[\s:=|]+/, '') || next;
}

export function cardAlertFields(sender, subject, ...sources) {
  const domain = sender?.address?.split('@').at(-1) || '';
  const senderName = sender?.name?.trim() || '';
  const issuer = issuers.find(([website, name]) =>
    website.test(domain.split('.').slice(-2).join('.')) || name.test(senderName));
  const topic = subject.replace(/^(?:\s*(?:re|fwd?)\s*:)+\s*/i, '');
  const bodies = sources.map(alertLines);
  const purchase = purchaseTopic.test(topic) || bodies.some(lines => purchaseTopic.test(lines.join(' ')));
  const card = cardContext.test(topic) || bodies.some(lines => lines.some(line => cardContext.test(line)));
  if (!issuer && !(purchase && card)) return;
  if (!purchase || nonPurchaseTopic.test(topic) || bodies.some(lines => nonPurchaseDetail.test(lines.join('\n')))) return {};

  const labeledAmounts = new Map();
  const proseAmounts = new Map();
  const labeledMerchants = new Map();
  const proseMerchants = new Map();
  const categoryNames = new Set();
  const proseDates = new Set();
  const dateSources = [];
  const addAmount = (target, value, evidence) => {
    const amount = labeledAmount.exec(value)?.[1];
    const cents = amount && centsFromInput(amount.replaceAll(',', ''));
    if (cents > 0 && cents <= 999999999) target.set(cents, evidence);
  };
  const addMerchant = (target, value) => {
    const name = value.replace(/\s+/g, ' ').replace(/,$/, '').replace(/\s+(?:store\s*)?#\s*\d+$/i, '').trim();
    if (name.length > 80 || !/\p{L}{2}/u.test(name) || /[@$<>]|https?:|^\d{1,2}:\d{2}\b|^[\w ]{1,25}:\s/i.test(name) ||
        /^(?:n\/a|unknown|unavailable|not available|pending|(?:(?:a|the) )?(?:participating )?merchant(?: name)?|see details)$/i.test(name) ||
        /^(?:(?:your|the|a) )?(?:(?:credit|debit) card\b|card(?: ending\b|$))/i.test(name) ||
        [amountLabel, dateLabel, categoryLabel].some(label => label.test(name)) ||
        issuers.some(([, issuerName]) => issuerName.test(name)) ||
        (senderName && name.toLowerCase() === senderName.toLowerCase())) return;
    target.set(name.toLowerCase(), name);
  };
  for (const lines of bodies) {
    dateSources.push(lines.map(line => line.replace(dateLabel, 'Transaction date')).join('\n'));
    for (const [index, line] of lines.entries()) {
      const next = lines[index + 1];
      const amount = labelValue(line, next, amountLabel);
      if (amount) addAmount(labeledAmounts, amount, line.includes(amount) ? line : line + ' ' + amount);
      const merchant = labelValue(line, next, merchantLabel);
      if (merchant) addMerchant(labeledMerchants, merchant);
      const category = labelValue(line, next, categoryLabel);
      const knownCategory = category && categories.find(([, pattern]) => pattern.test(category))?.[0];
      if (knownCategory) categoryNames.add(knownCategory);
    }
  }

  for (const text of [topic, ...bodies.map(lines => lines.join('\n'))]) {
    // Keep label/value fields out of prose matching while allowing wrapped sentences.
    const paragraphs = text.split(/\n(?=(?:[\w ]{1,45}\s*[:=]|if\b|view\b|manage\b))/i);
    for (const paragraph of paragraphs) {
      const prose = paragraph.replace(/\s+/g, ' ')
        .replace(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.(?=[ ,])/gi, '$1');
      for (const sentence of prose.split(/(?<=[.!?]) +/)) {
        if (!/\b(?:purchase|charge|transaction)\b/i.test(sentence) ||
            /\b(?:alert threshold|exceed(?:s|ed)?|minimum|limit|more than|greater than|or more|if you|please|declined|reversed)\b/i.test(sentence)) continue;
        for (const match of sentence.matchAll(proseAmount)) {
          const end = match.index + match[0].length;
          if (!/^[ \t]+(?:CAD|AUD|EUR|GBP|MXN|JPY)\b/i.test(sentence.slice(end))) {
            addAmount(proseAmounts, match[1] || match[2] || match[3], match[0]);
          }
        }
        if (purchaseTopic.test(sentence) || /\b(?:used|made) (?:your card|to make a purchase)\b/i.test(sentence) ||
            /\b(?:purchase|charge|transaction) (?:at|of|for|from)\b/i.test(sentence)) {
          for (const [, merchant] of sentence.matchAll(proseMerchant)) addMerchant(proseMerchants, merchant);
          const purchaseSentence = sentence.replace(/\b(?:posted|settled|processed) on\b.*$/i, '');
          for (const { index } of purchaseSentence.matchAll(/\bon\s+/gi)) {
            const date = leadingDate(purchaseSentence.slice(index + 2));
            if (date) proseDates.add(date);
          }
        }
      }
    }
  }
  const amounts = labeledAmounts.size ? labeledAmounts : proseAmounts;
  const merchants = labeledMerchants.size ? labeledMerchants : proseMerchants;
  const cents = amounts.size === 1 ? amounts.keys().next().value : undefined;
  const store = merchants.size === 1 ? merchants.values().next().value : undefined;
  const labeledDate = explicitPurchaseDateDetails(...dateSources);
  const date = labeledDate.date || (!labeledDate.ambiguous
    ? explicitPurchaseDate([...proseDates].map(value => 'Transaction date: ' + value).join('\n')) : undefined);
  return {
    store, date, amount: cents && (cents / 100).toFixed(2), evidence: amounts.get(cents),
    category: categoryNames.size === 1 ? categoryNames.values().next().value : suggestCategory(store, '') || 'Other',
    item: store ? 'Card purchase at ' + store : undefined,
  };
}
