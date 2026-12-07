import { centsFromInput } from './model.js';
import { purchaseDate, returnDeadline, warrantyExpiration } from './receipt-date.js';

let scriptReady;

const categoryClues = [
  ['Electronics', /\b(?:electronics|computer (?:store|repair)|cell phone repair|camera shop)\b/, /\b(usb(?:-c)?|hdmi|earbuds|headphones|charger|laptop|keyboard|monitor)\b/i],
  ['Clothing', /\b(?:clothing|apparel|outfitters|shoe (?:shop|store)|footwear|menswear|womenswear)\b/, /\b(shirts?|jeans|socks|pullover|hoodie|jacket|sneakers)\b/i],
  ['Home', /\b(?:hardware|furniture|home (?:goods|furnishings|improvement|decor)|paint supply|lumber|mattress)\b/, /\b(desk lamp|desk mat|bedding|curtains|cookware|paint roller|bath towel)\b/i],
  ['Groceries', /\b(?:grocer(?:y|ies)?|supermarkets?|food market|farmers market|produce market|butcher(?: shop)?|dairy market)\b/, /\b(rolled oats|yogurt|apples|bananas|eggs|milk|produce|ground beef)\b/i],
  ['Food', /\b(?:restaurants?|pizzeria|pizza|cafe|coffee|diner|taqueria|bistro|bakery|brewery|pub|tavern|noodle|ramen|sushi|barbecue|food truck|ice cream|steakhouse|sandwich shop)\b/, /\b(pizza|burritos?|cheeseburgers?|lattes?|cappuccinos?|espressos?|dine[- ]in|takeout)\b/i],
  ['Health', /\b(?:pharmac(?:y|ies)|drug ?store|clinic|dental|dentist|optical|optometry|urgent care|medical (?:center|supply)|health supply|physical therapy)\b/, /\b(thermometer|cold pack|bandages|vitamins|ibuprofen|acetaminophen|first aid)\b/i],
];

const merchantBrands = [
  ['Food', /\b(?:starbucks|dunkin|mcdonalds|chipotle|panera|burger king|subway|wendys|taco bell|chick fil a|dominos|pizza hut|five guys|doordash|uber eats|grubhub)\b/],
  ['Groceries', /\b(?:publix|safeway|wegmans|stop (?:and )?shop|market basket|food lion|aldi|kroger|trader joes|whole foods|hannaford|h e b|heb|shoprite|giant eagle|albertsons|shaws|instacart)\b/],
  ['Clothing', /\b(?:nike|adidas|gap|h (?:and )?m|marshalls|old navy|uniqlo|lululemon|foot locker|american eagle outfitters|tj ?maxx)\b/],
  ['Home', /\b(?:home depot|ace hardware|lowes|ikea|wayfair|menards|harbor freight|sherwin williams|pottery barn|crate (?:and )?barrel)\b/],
  ['Electronics', /\b(?:best ?buy|micro ?center|gamestop|newegg|b h photo|adorama)\b/],
  ['Health', /\b(?:cvs|walgreens|rite aid|duane reade|lenscrafters|warby parker)\b/],
];

export function suggestCategory(store, text) {
  const descriptor = (store || '').normalize('NFKD').toLowerCase();
  const name = descriptor.replace(/^\s*(?:sq|sp|pp|paypal|tst)\s*\*\s*/u, '')
    .replace(/\p{M}|[’']/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const brands = merchantBrands.filter(([, pattern]) => pattern.test(name));
  if (brands.length === 1) return brands[0][0];
  const itemLines = text.split('\n').filter(line => !/\b(?:survey|coupon|next purchase|returns? policy|visit us|savings club)\b/i.test(line));
  const itemText = itemLines.join(' ').toLowerCase();
  const matches = categoryClues.map(([category, merchant, items]) => ({
    category,
    merchant: merchant.test(name),
    score: new Set(itemText.match(new RegExp(items.source, 'gi')) || []).size,
  })).sort((a, b) => b.score - a.score);
  const byName = matches.filter(match => match.merchant);
  if (byName.length === 1) return byName[0].category;
  // Toast uses TST* followed by the restaurant name on the card statement.
  if (/^\s*tst\s*\*\s*[\p{L}\p{N}]/u.test(descriptor)) return 'Food';
  if (matches[0].score > matches[1].score) return matches[0].category;
}

function loadTesseract() {
  if (!scriptReady) {
    scriptReady = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/ocr/tesseract.min.js';
      script.onload = () => {
        if (globalThis.Tesseract) resolve(globalThis.Tesseract);
        else reject(new Error('The text recognition engine did not start.'));
      };
      script.onerror = () => {
        script.remove();
        reject(new Error('The text recognition engine could not be loaded.'));
      };
      document.head.append(script);
    }).catch(error => {
      scriptReady = undefined;
      throw error;
    });
  }
  return scriptReady;
}

export async function scanReceipt(image, setProgress) {
  if (['image/avif', 'image/bmp', 'image/gif'].includes(image.type)) {
    const bitmap = await createImageBitmap(image);
    const canvas = document.createElement('canvas');
    try {
      const scale = Math.min(1, 4096 / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    } finally {
      bitmap.close();
    }
    image = canvas;
  }
  const tesseract = await loadTesseract();
  const assets = new URL('/ocr/', location.origin);
  const worker = await new Promise((resolve, reject) => {
    // Language initialization failures can surface through errorHandler without settling createWorker.
    tesseract.createWorker('eng', tesseract.OEM.LSTM_ONLY, {
      corePath: assets.href,
      langPath: assets.href,
      workerPath: new URL('worker.min.js', assets).href,
      workerBlobURL: false,
      errorHandler: reject,
      logger: ({ status, progress }) => {
        if (status === 'recognizing text') setProgress(`Reading receipt… ${Math.round(progress * 100)}%`);
      },
    }).then(resolve, reject);
  });
  try {
    const { data } = await worker.recognize(image);
    return receiptFields(data.text);
  } finally {
    await worker.terminate();
  }
}

function merchantName(lines, sender, { allowUnlabeledMerchant = true, excludedMerchants = [] } = {}) {
  const normalizedName = name => name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  const excluded = new Set(excludedMerchants.map(normalizedName));
  function clean(line) {
    const name = line.replace(/^[\s*#=~|_-]+|[\s*#=~|_-]+$/g, '')
      .replace(/\s+(?:store\s*)?#\s*\d+.*$/i, '').trim();
    if (name.length > 80 || !/\p{L}{2}/u.test(name) || excluded.has(normalizedName(name)) ||
        /^(?:united states(?: of america)?|u\.?s\.?a\.?|united kingdom|canada|australia|new zealand)$/i.test(name) ||
        /(?:@|https?:|www\.|\$|\d[.,]\d{2}\b|\d{3}[- )]+\d{3}|^\d+\s|\.(?:com|net|org)\b)/i.test(name) ||
        /^(?:welcome|thank you|thanks|receipt|customer|buyer|bill to|billed to|ship to|sold to|prepared for|merchant copy|sales receipt|tax invoice|invoice|order|cashier|register|terminal|transaction|store\s*(?:no|number|\d)|date|tel|phone|total|subtotal|qty|item|description|payment|no.?reply|notifications?|dear|hello|hi)\b/i.test(name) ||
        /\b(?:avenue|street|boulevard|road)\s*$/i.test(name) || /,\s*[A-Z]{2}\s+\d{5}/i.test(name)) return;
    return name;
  }
  const sellerLabel = /^(?:(?:merchant(?: name)?|seller|vendor|store name)\s*[:=]|sold by\b\s*:?)\s*(.*)$/i;
  const sellers = new Map();
  for (const [index, line] of lines.slice(0, 160).entries()) {
    const match = sellerLabel.exec(line);
    const candidate = match && clean(match[1] || lines[index + 1] || '');
    if (candidate) sellers.set(normalizedName(candidate), candidate);
  }
  if (sellers.size === 1) return sellers.values().next().value;
  const labeled = /^(?:welcome to|receipt from)\s+(.+)$/i;
  const header = [];
  for (const line of lines.slice(0, 14)) {
    if (/^(?:sub\s*total|total|qty|description|item\s+price)\b/i.test(line) || /\d[.,]\d{2}\s*$/.test(line)) break;
    header.push(line);
  }
  for (const line of header) {
    const match = labeled.exec(line);
    if (match && clean(match[1])) return clean(match[1]);
  }
  if (sender && !/\b(?:square|paypal|stripe|clover|toast|shop pay)\b/i.test(sender)) {
    const candidate = clean(sender.replace(/\s+(?:order confirmations?|receipts?|notifications?)$/i, ''));
    if (candidate) return candidate;
  }
  if (sellers.size > 1) return;
  if (allowUnlabeledMerchant) {
    return header.filter((_, index) => !/^(?:customer(?: name)?|buyer|bill(?:ed)? to|ship to|sold to|prepared for)\s*:?$/i.test(header[index - 1] || ''))
      .map(clean).find(Boolean);
  }
}

export function receiptTotal(...sources) {
  const candidates = [];
  const pattern = /\b((?:grand|order|final)\s+total|total\s+(?:charged|paid|due|sale)|amount\s+(?:charged|paid|due)|total|(?:protection\s+)?plan\s+price)\b[\s:|=]*(?:total amount[\s:|=]+)?(?:[-–—][ \t]+)?(?:(?:USD|US\$|\$)\s*){0,2}((?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2})(?![\d.,])/gi;
  for (const source of sources) {
    const text = source.replace(/\u00a0/g, ' ').replace(/^(?:[ \t]*>[ \t]?)+/gm, '');
    for (const match of text.matchAll(pattern)) {
      const prefix = text.slice(Math.max(text.lastIndexOf('\n', match.index - 1) + 1, match.index - 28), match.index);
      if (/(?:sub|estimated|item|tax|savings|discount|line|shipping|handling|fee|refund)[ -]*$/i.test(prefix)) continue;
      const suffix = text.slice(match.index + match[0].length);
      if (/^[ \t]*(?:[-–—]|to\b)[ \t]*(?:USD|US\$|\$)?[ \t]*\d/i.test(suffix)) continue;
      const amount = match[2].replaceAll(',', '');
      const cents = centsFromInput(amount);
      if (cents <= 0 || cents > 999999999) continue;
      const label = match[1].toLowerCase().replace(/\s+/g, ' ');
      const rank = label.endsWith('plan price') ? 0 : label === 'total' ? 1 : /^(?:grand|order|final) total$/.test(label) ? 3 : 2;
      candidates.push({ amount, rank, evidence: match[0].replace(/\s+/g, ' ') });
    }
  }
  const highest = Math.max(...candidates.map(candidate => candidate.rank));
  const best = candidates.filter(candidate => candidate.rank === highest);
  if (best.length && best.every(candidate => candidate.amount === best[0].amount)) return best[0];
}

export function receiptFields(text, sender, merchantOptions) {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const store = merchantName(lines, sender, merchantOptions);
  const amount = receiptTotal(text)?.amount;
  const date = purchaseDate(text);
  return { store, date, amount, item: receiptItem(lines), category: suggestCategory(store, text + '\n' + (merchantOptions?.categoryHint || '')),
    returnBy: returnDeadline(date, text), warrantyEnd: warrantyExpiration(date, text) };
}

function receiptItem(lines) {
  const labeled = lines.map(line => line.match(/^(?:item(?: name)?|product name|purchase description)\s*:\s*(.+)$/i)?.[1]).filter(Boolean);
  const sellers = lines.flatMap((line, index) => /^sold by\s*:/i.test(line) ? [index] : []);
  let title;
  if (new Set(labeled).size === 1) {
    [title] = labeled;
  } else if (!labeled.length && sellers.length === 1 && lines.some(line => /^order summary$/i.test(line))) {
    const seller = sellers[0];
    const delivery = lines.findLastIndex((line, index) => index < seller && /^(?:delivered\b|your package (?:was|is)\b|arriving\b|shipped\b)/i.test(line));
    const candidates = delivery < 0 ? [] : lines.slice(delivery + 1, seller);
    if (candidates.length && candidates.length <= 5 && candidates.every(line =>
      /[\p{L}]/u.test(line) && !/^(?:qty|quantity|order|return|shipping|sold by)\b/i.test(line))) {
      title = candidates.join(' ').split(' | ')[0];
    }
  }
  return title?.trim().slice(0, 120);
}
